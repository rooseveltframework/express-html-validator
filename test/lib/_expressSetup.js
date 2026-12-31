// an express app to test against

const express = require('express')
const path = require('node:path')
const teddy = require('teddy')
const expressValidator = require('../..')
const testApp = express()

// invalid html to test against: the body tag is never terminated
const invalidHTML = `
    <!DOCTYPE html>
    <html lang='en'>
      <head>
        <meta charset='utf-8'>
      </head>
      <body
        <h1>hello</h1>
      </body>
    </html>`

// valid html to test against
const validHTML = `
    <!DOCTYPE html>
    <html lang='en'>
      <head>
        <meta charset='utf-8'>
        <title>Valid</title>
      </head>
      <body>
        <h1>hello</h1>
      </body>
    </html>`

// set up the teddy templating engine
testApp.set('views', path.join(__dirname, 'templates'))
testApp.set('view engine', 'html')
testApp.engine('html', teddy.__express)

// set up the express validator
expressValidator(testApp, {
  exceptions: {
    routes: ['/render-exception-route', '/mounted/exempt*', '/array-exempt'],
    header: 'Partial',
    modelValue: '_disableValidator'
  }
})

// invalid html res.send
testApp.get('/invalid', (req, res) => {
  res.send(invalidHTML)
})

// invalid html res.sendFile
testApp.get('/invalid-file', (req, res) => {
  res.sendFile(path.join(__dirname, 'templates/invalidPlain.html'))
})

// invalid html res.send with exception header value
testApp.get('/exception-header', (req, res) => {
  res.set('partial', true)

  res.send(invalidHTML)
})

// invalid html res.render with model
testApp.get('/render', (req, res) => {
  res.render('invalidTemplate', { hello: 'world' })
})

// invalid html res.render without model
testApp.get('/render-empty-model', (req, res) => {
  res.render('invalidTemplate')
})

// invalid html res.render with callback
testApp.get('/render-callback', (req, res) => {
  res.render('invalidTemplate', (e, html) => {
    res.send(html)
  })
})

// invalid html res.render with model and callback
testApp.get('/render-model-callback', (req, res) => {
  res.render('invalidTemplate', { hello: 'world' }, (e, html) => {
    res.send(html)
  })
})

// invalid html res.render with model exception route
testApp.get('/render-exception-route', (req, res) => {
  res.render('invalidTemplate', {})
})

// invalid html res.render with model exception value
testApp.get('/render-exception-model', (req, res) => {
  res.render('invalidTemplate', { _disableValidator: true })
})

// invalid html res.render with model exception value and callback
testApp.get('/render-exception-model-callback', (req, res) => {
  res.render('invalidTemplate', { _disableValidator: true }, (e, html) => {
    res.send(html)
  })
})

// valid html res.send
testApp.get('/valid', (req, res) => {
  res.send(validHTML)
})

// valid html res.sendFile
testApp.get('/valid-file', (req, res) => {
  res.sendFile(path.join(__dirname, 'templates/validPlain.html'))
})

// valid html res.render
testApp.get('/render-valid', (req, res) => {
  res.render('validTemplate')
})

// no html on res.json
testApp.get('/json', (req, res) => {
  res.json({ hello: 'world' })
})

// valid html written to the response in several chunks
testApp.get('/chunked', (req, res) => {
  res.type('html')
  for (const chunk of validHTML.match(/[\s\S]{1,20}/g)) res.write(chunk)
  res.end()
})

// valid html with a character that is encoded differently in latin1 and utf-8
testApp.get('/latin1', (req, res) => {
  res.set('Content-Type', 'text/html; charset=latin1')
  res.send(Buffer.from(validHTML.replace('hello', 'olé'), 'latin1'))
})

// invalid html sent with its own charset and transfer encoding
testApp.get('/latin1-invalid', (req, res) => {
  res.set('Content-Type', 'text/html; charset=latin1')
  res.set('Transfer-Encoding', 'chunked')
  res.end(invalidHTML)
})

// invalid html sent with a status other than 200, which the validator ignores
testApp.get('/not-found', (req, res) => {
  res.status(404).send(invalidHTML)
})

// valid html on a response that is ended twice
testApp.get('/ended-twice', (req, res) => {
  res.send(validHTML)
  res.end()
})

// valid html followed by an error
testApp.get('/throw-after-send', (req, res) => {
  res.send(validHTML)
  throw new Error('thrown after sending the response')
})

// an error after the first part of the html is written
testApp.get('/throw-after-write', (req, res) => {
  res.type('html')
  res.write('<!-- first part -->')
  throw new Error('thrown after writing a part of the response')
})

// valid html sent through the raw node.js response api with a headers object and write and end callbacks
testApp.get('/raw', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html' })
  res.write(validHTML.slice(0, 20), () => {})
  res.end(validHTML.slice(20), () => {})
})

// valid html sent through the raw node.js response api, ending the response with nothing but a callback
testApp.get('/raw-end-callback', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html' })
  res.write(validHTML)
  res.end(() => {})
})

// valid html sent through the raw node.js response api with a list of headers in which one is repeated
testApp.get('/raw-headers-list', (req, res) => {
  res.writeHead(200, ['Content-Type', 'text/html', 'Set-Cookie', 'a=1', 'Set-Cookie', 'b=2'])
  res.end(validHTML)
})

// invalid html on a route defined with a regex
testApp.get(/^\/regex-route$/, (req, res) => {
  res.send(invalidHTML)
})

// invalid html on a route defined with an array of paths, one of which is a route exception
testApp.get(['/array-exempt', '/array-other'], (req, res) => {
  res.send(invalidHTML)
})

// invalid html on routes defined on a router mounted under a path, where req.route.path is relative to the mount point
const router = express.Router()
router.get('/exempt', (req, res) => {
  res.send(invalidHTML)
})
router.get('/checked', (req, res) => {
  res.send(invalidHTML)
})
testApp.use('/mounted', router)

// invalid html containing a textarea
testApp.get('/textarea', (req, res) => {
  res.send(invalidHTML.replace('<h1>hello</h1>', '<textarea></textarea><p id="leaked">leaked</p>'))
})

// invalid html sent with a custom status message through the raw node.js response api
testApp.get('/raw-status-message', (req, res) => {
  res.writeHead(200, 'Fine', { 'Content-Type': 'text/html' })
  res.end(invalidHTML)
})

// invalid html sent with a custom status message
testApp.get('/status-message', (req, res) => {
  res.statusMessage = 'Fine'
  res.send(invalidHTML)
})

// invalid html marked as encoded
testApp.get('/encoded', (req, res) => {
  res.set('Content-Encoding', 'identity')
  res.send(invalidHTML)
})

// invalid html sent from middleware, where req.route is undefined
testApp.use('/middleware', (req, res) => {
  res.send(invalidHTML)
})

// valid html sent from an error handler
testApp.use((error, req, res, next) => {
  if (res.headersSent) return
  res.status(500).send(`${validHTML}<!-- ${error.message} -->`)
})

module.exports = { invalidHTML, testApp, validHTML }
