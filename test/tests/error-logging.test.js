describe('graphql - error logging', () => {
  const cds = require('@sap/cds')
  const path = require('path')
  const { gql } = require('../util')
  const cds9 = cds.version.split('.')[0] < 10

  const { axios, POST } = cds.test(path.join(__dirname, '../resources/error-handling'))
  // Prevent axios from throwing errors for non 2xx status codes
  axios.defaults.validateStatus = false

  const clientError = gql`
    mutation {
      ValidationErrorsService {
        A {
          create(input: { id: 1 }) {
            id
          }
        }
      }
    }
  `
  const serverError = gql`
    {
      CustomHandlerErrorsService {
        A {
          nodes {
            id
          }
        }
      }
    }
  `

  let _warn = []
  let _error = []
  const levels = {}

  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation((...s) => _warn.push(s))
    jest.spyOn(console, 'error').mockImplementation((...s) => _error.push(s))
    for (const id of ['cds', 'graphql']) levels[id] = cds.log(id).level
  })

  afterEach(() => {
    jest.restoreAllMocks()
    _warn = []
    _error = []
    for (const id in levels) cds.log(id, levels[id])
  })

  // The level of the generic cds logger has no effect on the errors of the GraphQL adapter
  test.each(['warn', 'error'])('errors are logged on the graphql logger with the cds logger at %s', async level => {
    cds.log('cds', level)

    await POST('/graphql', { query: clientError })
    expect(_warn.length).toBe(1)
    expect(_warn[0][0]).toMatch(/\[graphql\]/)
    expect(_warn[0][1]).toMatchObject({ code: 'ASSERT_MANDATORY' })

    await POST('/graphql', { query: serverError })
    expect(_error.length).toBe(1)
    expect(_error[0][0]).toMatch(/\[graphql\]/)
    expect(_error[0][1]).toMatchObject({ message: 'Error on READ A', myProperty: 'My value A1' })
  })

  test('the level of the graphql logger applies', async () => {
    cds.log('graphql', 'error')

    await POST('/graphql', { query: clientError })
    expect(_warn.length).toBe(0)

    await POST('/graphql', { query: serverError })
    expect(_error.length).toBe(1)
  })

  test('messages are logged in the default language', async () => {
    const en = await POST('/graphql', { query: clientError })
    const de = await POST('/graphql', { query: clientError }, { headers: { 'Accept-Language': 'de' } })
    expect(de.data.errors[0].message).not.toBe(en.data.errors[0].message)
    const logged = _warn[1][1].message
    expect(logged).not.toBe(de.data.errors[0].message)
    expect(logged).not.toMatch(/^ASSERT_/)
    // @sap/cds 9 logs the text of its own bundle rather than the application's one
    if (!cds9) expect(logged).toBe(en.data.errors[0].message)
  })

  // The base class has the error helpers since @sap/cds 10, so the module kept for compatibility isn't needed there
  ;(cds9 ? test.skip : test)('the error module of the OData adapter is not loaded', async () => {
    await POST('/graphql', { query: clientError })
    await POST('/graphql', { query: serverError })
    const loaded = Object.keys(require.cache).filter(f =>
      f.endsWith(path.join('libx', 'odata', 'middleware', 'error.js'))
    )
    expect(loaded).toEqual([])
  })
})
