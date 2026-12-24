import http from 'node:http'
import process from 'node:process'

const args = process.argv.slice(2)

if (args.includes('--version')) {
  if (process.env.FAKE_ROJO_BAD_VERSION === '1') {
    console.error("Failed to find tool 'rojo' in any project manifest")
    process.exit(1)
  }
  console.log('Rojo 7.7.1')
  process.exit(0)
}

if (args[0] === 'serve') {
  if (process.env.FAKE_ROJO_FAIL === '1') {
    console.error('fake rojo failed to serve')
    process.exit(1)
  }
  const portIndex = args.indexOf('--port')
  const port = portIndex >= 0 ? Number(args[portIndex + 1]) : 34872
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ version: '7.7.1', path: request.url }))
  })
  server.listen(port, '127.0.0.1', () => {
    console.log(`Rojo server listening at http://127.0.0.1:${port}`)
  })
  process.on('SIGTERM', () => server.close(() => process.exit(0)))
  process.on('SIGINT', () => server.close(() => process.exit(0)))
} else {
  console.error(`unexpected fake rojo args: ${args.join(' ')}`)
  process.exit(1)
}
