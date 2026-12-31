const fs = require('node:fs')
const path = require('node:path')
const { HtmlValidate, Severity } = require('html-validate')
const Prism = require('prismjs')
const errorPage = fs.readFileSync(path.join(__dirname, 'templates/errorPage.html'), 'utf8')
const prismStyle = fs.readFileSync(require.resolve('prismjs/themes/prism.css'), 'utf8')
const modelReference = Symbol('expressHtmlValidatorModel') // where the model passed to res.render is stored on the response

function escapeHtml (string) {
  return string.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&#34;').replace(/'/g, '&#39;')
}

// warn about params that look like a typo of a supported one. other unknown params are ignored, since roosevelt passes some of its own
function warnAboutTypos (params, supportedParams) {
  for (const name in params) {
    if (supportedParams.includes(name)) continue
    const suggestion = supportedParams.find(param => {
      // levenshtein distance, computed one row at a time
      let row = Array.from({ length: param.length + 1 }, (_, index) => index)
      for (let i = 1; i <= name.length; i++) {
        const nextRow = [i]
        for (let j = 1; j <= param.length; j++) {
          nextRow[j] = Math.min(row[j] + 1, nextRow[j - 1] + 1, row[j - 1] + (name[i - 1].toLowerCase() === param[j - 1].toLowerCase() ? 0 : 1))
        }
        row = nextRow
      }
      return row[param.length] <= param.length / 3
    })
    if (suggestion) process.emitWarning(`express-html-validator: there is no "${name}" param, so it has no effect. Did you mean "${suggestion}"?`)
  }
}

module.exports = (app, params) => {
  // the app is optional
  if (typeof app?.listen !== 'function') {
    params = app
    app = null
  }
  const { exceptions, validatorConfig } = params || {}
  warnAboutTypos(params, ['exceptions', 'validatorConfig'])
  warnAboutTypos(exceptions, ['routes', 'header', 'modelValue'])
  const routeExceptions = [exceptions?.routes].flat().filter(route => typeof route === 'string')
  const headerException = (exceptions?.header || 'Partial').toLowerCase()
  const modelException = exceptions?.modelValue || '_disableValidator'

  // use the rules passed in, the ones in the app's config file, or the defaults
  let rules = validatorConfig
  if (typeof rules !== 'object' || !Object.keys(rules || {}).length) {
    // the app root is the folder the app was started from if it has a package.json, otherwise the folder this module is in. a folder inside of node_modules stands for the app it is installed in
    const [startDir, installDir] = [process.cwd(), __dirname].map(dir => dir.split(`${path.sep}node_modules${path.sep}`)[0])
    const configFile = path.join(fs.existsSync(path.join(startDir, 'package.json')) ? startDir : installDir, '.htmlValidate.json')
    rules = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, 'utf8')) : { extends: ['html-validate:standard'] }
  }
  const htmlValidate = new HtmlValidate(rules)

  // returns the html unchanged if it is valid, or an error page if it isn't
  function validate (html) {
    const report = htmlValidate.validateStringSync(html)
    if (report.valid) return html

    const lineMessages = {} // the messages reported on each line
    let errors = ''
    let warnings = ''
    for (const { message, severity, line, column } of report.results[0].messages) {
      const text = escapeHtml(message)
      const entry = `${text}\nAt line ${line}, column ${column}\n\n`
      if (severity === Severity.ERROR) errors += entry
      else warnings += entry
      lineMessages[line] = [...(lineMessages[line] || []), text]
    }

    // highlight the markup, then split it into lines. spans still open at the end of a line are closed there and reopened on the next one
    const openSpans = []
    const lines = Prism.highlight(html, Prism.languages.markup, 'markup').split(/\r?\n/).map((line, index) => {
      const reopenedSpans = openSpans.join('')
      for (const [tag] of line.matchAll(/<span[^>]*>|<\/span>/g)) {
        if (tag === '</span>') openSpans.pop()
        else openSpans.push(tag)
      }
      const messages = lineMessages[index + 1]
      const attributes = messages ? `title='${messages.join('&#10;')}' class='line-numbers error'` : "class='line-numbers'" // &#10; is a line break
      return `<span ${attributes}>${reopenedSpans}${line}${'</span>'.repeat(openSpans.length)}</span>`
    })

    // fill in the placeholders in the error page
    const values = {
      prismStyle,
      lineNumberWidth: String(lines.length).length,
      errors,
      warnings: warnings && `<h2>Warnings:</h2>\n<code class="validatorWarnings">${warnings}</code>`,
      markup: lines.join(''),
      rawMarkup: escapeHtml(html)
    }
    return errorPage.replace(/\$\{(\w+)\}/g, (placeholder, name) => values[name])
  }

  if (app) {
    // store the model passed to res.render on the response
    const { render } = app.response
    app.response.render = function (...args) {
      if (args[1] && typeof args[1] === 'object') this[modelReference] = args[1]
      return render.apply(this, args)
    }

    // hold html responses back until they are validated
    //
    // derived from the tamper module: https://github.com/fgnass/tamper (MIT, Copyright (c) 2019 Felix Gnass)
    app.use((req, res, next) => {
      const { end, write, writeHead } = res
      const chunks = []
      let isHeld // undefined until the headers are set
      let areHeadersHeld = false // whether writeHead was called while the response was held back. if it was not, the original end calls it

      // store a chunk of the body if the response is held back, and return whether it is
      function hold (chunk, encoding) {
        if (isHeld === undefined) {
          // a route can have a list of paths, some of which can be regexes, and they are relative to the router the route is on
          const routePaths = [req.route?.path].flat().filter(routePath => typeof routePath === 'string').map(routePath => routePath === '/' ? req.baseUrl || '/' : req.baseUrl + routePath)

          isHeld = Boolean(
            req.method !== 'HEAD' &&
            res.statusCode === 200 &&
            res.get('Content-Type')?.includes('text/html') &&
            !res.get('Content-Encoding') && // encoded bodies, such as compressed ones, can't be read as html
            !req.headers[headerException] &&
            !res.get(headerException) &&
            !res[modelReference]?.[modelException] &&
            !routePaths.some(routePath => routeExceptions.some(route => path.posix.matchesGlob(routePath, path.posix.normalize(route))))
          )
        }
        if (isHeld && chunk && typeof chunk !== 'function') chunks.push(Buffer.from(chunk, encoding))
        return isHeld
      }

      res.writeHead = (statusCode, message, headers) => {
        res.statusCode = statusCode
        if (typeof message === 'string') res.statusMessage = message
        else headers ??= message // the message is optional
        if (Array.isArray(headers)) {
          // a flat list of names and values, in which a name can be repeated
          for (let i = 0; i < headers.length; i += 2) res.removeHeader(headers[i])
          for (let i = 0; i < headers.length; i += 2) res.appendHeader(headers[i], headers[i + 1])
        } else for (const [name, value] of Object.entries(headers || {})) res.setHeader(name, value)

        areHeadersHeld = hold()
        return areHeadersHeld ? res : writeHead.call(res, statusCode)
      }

      res.write = (...args) => {
        if (!hold(...args)) return write.apply(res, args)
        const callback = args.find(arg => typeof arg === 'function')
        if (callback) process.nextTick(callback)
        return true
      }

      res.end = (...args) => {
        if (!hold(...args)) return end.apply(res, args)
        isHeld = false
        let body = Buffer.concat(chunks)
        try {
          const html = body.toString()
          const page = validate(html)
          if (page !== html) {
            body = Buffer.from(page)
            res.statusCode = 500
            res.statusMessage = 'Internal Server Error'
            res.type('html')
            res.set('Cache-Control', 'no-store')
            res.removeHeader('ETag')
          }
        } catch (error) {
          process.emitWarning(error) // the page is sent unchanged if the validator fails
        }
        if (res.hasHeader('Content-Length')) res.setHeader('Content-Length', body.length)
        if (areHeadersHeld) writeHead.call(res, res.statusCode)
        return end.call(res, body, args.find(arg => typeof arg === 'function'))
      }

      next()
    })
  }

  return async html => validate(html)
}
