const assert = require('node:assert/strict')
const { once } = require('node:events')
const express = require('express')
const fs = require('node:fs')
const path = require('node:path')
const { after, before, test } = require('node:test')
const expressValidator = require('..')
const { invalidHTML, testApp, validHTML } = require('./lib/_expressSetup')
const fixtures = path.join(__dirname, 'fixtures')
const validationFailed = 'HTML did not pass validator'
const servers = []
let origin // of the test app

before(async () => {
  origin = await start(testApp)
})

after(() => {
  for (const server of servers) server.close()
})

// start an app on a free port and return its origin
async function start (app) {
  const server = app.listen(0)
  servers.push(server)
  await once(server, 'listening')
  return `http://localhost:${server.address().port}`
}

// make a request against the test app, or against another one if it is given a full url
async function get (route, headers) {
  const res = await fetch(new URL(route, origin), { headers })
  return { status: res.status, text: await res.text() }
}

// build a validator as though it were running in the given app root
function validatorFromAppRoot (fixture, params) {
  const previousCwd = process.cwd()
  process.chdir(path.join(fixtures, fixture))
  try {
    return expressValidator(params)
  } finally {
    process.chdir(previousCwd)
  }
}

test('standalone validator flags invalid HTML', async () => {
  const validate = expressValidator({})
  const text = await validate(invalidHTML)

  assert.ok(text.includes(validationFailed))
  assert.match(text, /failed to tokenize/) // malformed markup is reported as a parser error
})

test('standalone validator passes valid HTML through untouched', async () => {
  const validate = expressValidator({})
  const text = await validate(validHTML)

  assert.equal(text, validHTML)
})

test('invalid HTML on res.send', async () => {
  const res = await get('/invalid')

  assert.equal(res.status, 500)
  assert.ok(res.text.includes(validationFailed))
  assert.match(res.text, /failed to tokenize/)
})

test('invalid HTML on res.sendFile', async () => {
  const res = await get('/invalid-file')

  assert.equal(res.status, 500)
  assert.ok(res.text.includes(validationFailed))
  assert.match(res.text, /failed to tokenize/)
})

test('invalid HTML on res.render with empty model', async () => {
  const res = await get('/render-empty-model')

  assert.equal(res.status, 500)
  assert.ok(res.text.includes(validationFailed))
})

test('invalid HTML on res.render with model', async () => {
  const res = await get('/render')

  assert.equal(res.status, 500)
  assert.ok(res.text.includes(validationFailed))
  assert.match(res.text, /element must have/) // this template is invalid in a way that the template engine leaves alone
})

test('invalid HTML on res.render with callback', async () => {
  const res = await get('/render-callback')

  assert.equal(res.status, 500)
  assert.ok(res.text.includes(validationFailed))
})

test('invalid HTML on res.render with model and callback', async () => {
  const res = await get('/render-model-callback')

  assert.equal(res.status, 500)
  assert.ok(res.text.includes(validationFailed))
})

test('invalid HTML sent from middleware rather than a route', async () => {
  const res = await get('/middleware')

  assert.equal(res.status, 500)
  assert.ok(res.text.includes(validationFailed))
  assert.match(res.text, /failed to tokenize/)
})

test('reassembles a response written in multiple chunks', async () => {
  const res = await get('/chunked')

  assert.equal(res.status, 200)
  assert.equal(res.text, validHTML)
})

test('valid HTML sent through the raw response API', async () => {
  const res = await get('/raw')

  assert.equal(res.status, 200)
  assert.equal(res.text, validHTML)
})

test('valid HTML sent through the raw response API ending with only a callback', async () => {
  const res = await get('/raw-end-callback')

  assert.equal(res.status, 200)
  assert.equal(res.text, validHTML)
})

test('sends valid HTML that is not UTF-8 untouched', async () => {
  const res = await fetch(`${origin}/latin1`)
  const body = Buffer.from(await res.arrayBuffer())

  assert.equal(res.status, 200)
  assert.equal(body.toString('latin1'), validHTML.replace('hello', 'olé'))
})

test('keeps repeated headers sent through the raw response API', async () => {
  const res = await fetch(`${origin}/raw-headers-list`)

  assert.equal(res.status, 200)
  assert.deepEqual(res.headers.getSetCookie(), ['a=1', 'b=2'])
})

test('sends the headers of the page in response to a HEAD request', async () => {
  const res = await fetch(`${origin}/valid`, { method: 'HEAD' })

  assert.equal(res.status, 200)
  assert.equal(Number(res.headers.get('content-length')), Buffer.byteLength(validHTML))
})

test('ending a response twice', async () => {
  const res = await get('/ended-twice')

  assert.equal(res.status, 200)
  assert.equal(res.text, validHTML)
})

test('an error thrown after the response is sent', async () => {
  const res = await get('/throw-after-send')

  assert.equal(res.status, 200)
  assert.equal(res.text, validHTML)
})

test('an error thrown after a part of the response is written', async () => {
  const res = await get('/throw-after-write')

  assert.equal(res.status, 500)
  assert.equal(res.text, `<!-- first part -->${validHTML}<!-- thrown after writing a part of the response -->`)
})

test('middleware added after the validator that also wraps the response', async () => {
  const app = express()
  expressValidator(app)
  app.use((req, res, next) => {
    const { end, write, writeHead } = res

    // change each chunk of the body, like compression does
    res.write = chunk => write.call(res, chunk.replace('hello', 'goodbye'))

    // set a cookie when the headers are written, and write them before ending the response, like express-session does
    res.writeHead = (...args) => {
      res.append('Set-Cookie', 'a=1')
      return writeHead.apply(res, args)
    }
    res.end = () => {
      if (!res.headersSent) res.writeHead(res.statusCode)
      return end.call(res)
    }
    next()
  })
  app.get('/text', (req, res) => {
    res.type('text')
    res.write('hello ')
    res.write('hello')
    res.end()
  })
  app.get('/html', (req, res) => {
    res.type('html')
    res.write(validHTML)
    res.end()
  })
  const wrappedOrigin = await start(app)

  assert.equal((await get(`${wrappedOrigin}/text`)).text, 'goodbye goodbye')
  assert.equal((await get(`${wrappedOrigin}/html`)).text, validHTML.replace('hello', 'goodbye'))
  assert.deepEqual((await fetch(`${wrappedOrigin}/html`)).headers.getSetCookie(), ['a=1'])
})

test('middleware added before the validator that sets a header when the response ends', async () => {
  const app = express()
  app.use((req, res, next) => {
    const { end } = res
    res.end = (...args) => {
      res.set('X-Ended', 'yes')
      return end.apply(res, args)
    }
    next()
  })
  expressValidator(app)
  app.get('/html', (req, res) => {
    res.send(validHTML)
  })
  app.get('/json', (req, res) => {
    res.json({ hello: 'world' })
  })
  const wrappedOrigin = await start(app)

  for (const route of ['/html', '/json']) {
    const res = await fetch(`${wrappedOrigin}${route}`)

    assert.equal(res.status, 200)
    assert.equal(res.headers.get('x-ended'), 'yes')
  }
})

test('send the response untouched when the validator itself fails', async t => {
  const emitWarning = t.mock.method(process, 'emitWarning', () => {})
  const app = express()
  expressValidator(app, { validatorConfig: { extends: ['html-validate:does-not-exist'] } })
  app.get('/', (req, res) => {
    res.send(validHTML)
  })
  const res = await get(await start(app))

  assert.equal(res.status, 200)
  assert.equal(res.text, validHTML)
  assert.match(emitWarning.mock.calls[0].arguments[0].message, /Failed to load configuration/)
})

test('skips validation on responses that are not a 200', async () => {
  const res = await get('/not-found')

  assert.equal(res.status, 404)
  assert.equal(res.text, invalidHTML)
})

test('sets the correct content length on a rewritten response', async () => {
  const res = await fetch(`${origin}/invalid`)
  const text = await res.text()

  assert.equal(res.status, 500)
  assert.equal(Number(res.headers.get('content-length')), Buffer.byteLength(text))
})

test('validates routes defined with a regex rather than crashing', async () => {
  const res = await get('/regex-route')

  assert.equal(res.status, 500)
  assert.ok(res.text.includes(validationFailed))
})

test('skip validation on a route defined with an array of paths that includes an exception', async () => {
  const res = await get('/array-other')

  assert.equal(res.status, 200)
  assert.equal(res.text, invalidHTML)
})

test('skip validation on an exception route inside a mounted router', async () => {
  const res = await get('/mounted/exempt')

  assert.equal(res.status, 200)
  assert.equal(res.text, invalidHTML)
})

test('validates non-exception routes inside a mounted router', async () => {
  const res = await get('/mounted/checked')

  assert.equal(res.status, 500)
  assert.ok(res.text.includes(validationFailed))
})

test('a textarea in the page does not break out of the error page raw markup', async () => {
  const res = await get('/textarea')
  const rawMarkup = res.text.slice(res.text.indexOf('<textarea hidden>'))

  assert.equal(res.status, 500)
  assert.ok(!res.text.includes('<p id="leaked">'), 'the page markup must not be rendered live on the error page')
  assert.match(rawMarkup, /^<textarea hidden>\s*&lt;!DOCTYPE html&gt;/)
  assert.ok(rawMarkup.includes('&lt;/textarea&gt;&lt;p id=&#34;leaked&#34;&gt;'))
})

test('replaces the headers that describe the original body on a rewritten response', async () => {
  const res = await fetch(`${origin}/invalid-file`)

  assert.equal(res.status, 500)
  assert.equal(res.headers.get('etag'), null)
  assert.equal(res.headers.get('cache-control'), 'no-store')
})

test('sends the error page as UTF-8 regardless of the charset of the original body', async () => {
  const res = await fetch(`${origin}/latin1-invalid`)

  assert.equal(res.status, 500)
  assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8')
  assert.ok((await res.text()).includes(validationFailed))
})

test('keeps the etag on a response that is not rewritten', async () => {
  const res = await fetch(`${origin}/valid`)

  assert.equal(res.status, 200)
  assert.ok(res.headers.get('etag'))
})

test('drops a custom status message when the status is changed to 500', async () => {
  for (const route of ['/status-message', '/raw-status-message']) {
    const res = await fetch(`${origin}${route}`)

    assert.equal(res.status, 500)
    assert.equal(res.statusText, 'Internal Server Error')
  }
})

test('skip validation on encoded responses', async () => {
  const res = await get('/encoded')

  assert.equal(res.status, 200)
  assert.equal(res.text, invalidHTML)
})

test('lists every message reported on a line in its tooltip and separates warnings from errors', async () => {
  const validate = expressValidator({ validatorConfig: { rules: { 'attr-quotes': ['error', { style: 'double' }], 'no-inline-style': 'warn' } } })
  const text = await validate("<!DOCTYPE html>\n<html lang='en'><head><title>t</title></head><body><p style='color:red'>hi</p></body></html>")

  assert.match(text, /<h2>Errors:<\/h2>\s*<code class="validatorErrors">[^<]*Attribute &#34;lang&#34;/)
  assert.match(text, /<h2>Warnings:<\/h2>\s*<code class="validatorWarnings">[^<]*[Ii]nline style/)
  const tooltip = text.match(/<span title='([^']*)' class='line-numbers error'>/)[1]
  assert.equal(tooltip.split('&#10;').length, 3) // two quote errors and an inline style warning, all on line 2
})

test('highlights constructs that span several lines', async () => {
  const validate = expressValidator({})
  const text = await validate('<!DOCTYPE html>\n<html lang="en"><head><title>t</title></head><body><!-- one\ntwo --><img></body></html>')
  const lines = [...text.matchAll(/<span (?:title='[^']*' )?class='line-numbers[^']*'>([\s\S]*?)<\/span>(?=<span (?:title='[^']*' )?class='line-numbers|<\/code>)/g)].map(match => match[1])

  assert.equal(lines.length, 3)
  assert.match(lines[2], /^<span class="token comment">two --><\/span>/) // the second line of the comment is still highlighted as a comment
})

test('the error page is valid HTML', async () => {
  const validate = expressValidator({})
  const errorPage = await validate(invalidHTML)

  assert.ok(errorPage.includes(validationFailed))
  assert.equal(await validate(errorPage), errorPage)
})

test('valid HTML on res.send', async () => {
  const res = await get('/valid')

  assert.equal(res.status, 200)
  assert.ok(!res.text.includes(validationFailed))
})

test('valid HTML on res.sendFile', async () => {
  const res = await get('/valid-file')

  assert.equal(res.status, 200)
  assert.ok(!res.text.includes(validationFailed))
})

test('valid HTML on res.render', async () => {
  const res = await get('/render-valid')

  assert.equal(res.status, 200)
  assert.ok(!res.text.includes(validationFailed))
})

test('skip validation when hitting the exception route', async () => {
  const res = await get('/render-exception-route')

  assert.equal(res.status, 200)
  assert.ok(!res.text.includes(validationFailed))
})

test('route exceptions can be a single string, and ones that are not strings are ignored', async () => {
  for (const routes of ['/exempt', [/.*/, '/exempt']]) {
    const app = express()
    expressValidator(app, { exceptions: { routes } })
    app.get('/exempt', (req, res) => {
      res.send(invalidHTML)
    })
    app.get('/checked', (req, res) => {
      res.send(invalidHTML)
    })
    const exceptionsOrigin = await start(app)

    assert.equal((await get(`${exceptionsOrigin}/exempt`)).status, 200)
    assert.equal((await get(`${exceptionsOrigin}/checked`)).status, 500)
  }
})

test('skip validation when res.render model includes exception', async () => {
  const res = await get('/render-exception-model')

  assert.equal(res.status, 200)
  assert.ok(!res.text.includes(validationFailed))
})

test('skip validation when res.render model includes exception and a callback', async () => {
  const res = await get('/render-exception-model-callback')

  assert.equal(res.status, 200)
  assert.ok(!res.text.includes(validationFailed))
})

test('skip validation when request header includes exception', async () => {
  const res = await get('/invalid', { partial: true })

  assert.equal(res.status, 200)
  assert.ok(!res.text.includes(validationFailed))
})

test('skip validation when response header includes exception', async () => {
  const res = await get('/exception-header')

  assert.equal(res.status, 200)
  assert.ok(!res.text.includes(validationFailed))
})

test('skip validation on res.json', async () => {
  const res = await get('/json')

  assert.equal(res.status, 200)
  assert.ok(!res.text.includes(validationFailed))
})

test('use config file when validatorConfig is empty', async () => {
  for (const validatorConfig of [undefined, null, {}]) {
    const validate = validatorFromAppRoot('configured', { validatorConfig })
    const text = await validate(validHTML) // the config file demands double quoted attributes and this markup uses single quotes

    assert.ok(text.includes(validationFailed))
  }
})

test('use validatorConfig when one is supplied, ignoring the config file', async () => {
  const validate = validatorFromAppRoot('configured', { validatorConfig: { extends: ['html-validate:standard'] } })
  const text = await validate(validHTML)

  assert.equal(text, validHTML)
})

test('use config file from the app root when running from inside node_modules', async () => {
  const nestedDir = path.join(fixtures, 'configured', 'node_modules', 'some-package')
  fs.mkdirSync(nestedDir, { recursive: true })

  try {
    const validate = validatorFromAppRoot(path.join('configured', 'node_modules', 'some-package'), {})
    const text = await validate(validHTML)

    assert.ok(text.includes(validationFailed))
  } finally {
    fs.rmSync(path.join(fixtures, 'configured', 'node_modules'), { recursive: true, force: true })
  }
})

test('use defaults when validatorConfig is an empty object and no config file exists', async () => {
  const validate = validatorFromAppRoot('unconfigured', { validatorConfig: {} })
  const text = await validate(validHTML)

  assert.equal(text, validHTML)
})

test('use defaults when started outside of an app', async () => {
  const validate = validatorFromAppRoot('.', {})
  const text = await validate(validHTML)

  assert.equal(text, validHTML)
})

test('warns about params that look like a typo of a supported one', t => {
  const emitWarning = t.mock.method(process, 'emitWarning', () => {})
  expressValidator({ enable: true, validatorConfg: {}, exceptions: { route: [], modelvalue: '' } })
  const suggestions = emitWarning.mock.calls.map(call => call.arguments[0].match(/Did you mean "(\w+)"/)[1])

  assert.deepEqual(suggestions, ['validatorConfig', 'routes', 'modelValue'])
})

test('concurrent requests do not share render models with each other', async () => {
  const requests = []
  for (let i = 0; i < 10; i++) {
    requests.push(get('/render-exception-model'), get('/render'))
  }
  const responses = await Promise.all(requests)

  for (const [index, res] of responses.entries()) {
    const exempt = index % 2 === 0
    assert.equal(res.status, exempt ? 200 : 500)
    assert.equal(res.text.includes(validationFailed), !exempt)
  }
})
