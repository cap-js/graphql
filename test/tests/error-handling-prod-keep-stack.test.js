describe('graphql - error handling in production with keep_error_stack', () => {
  process.env.NODE_ENV = 'production'
  const cds = require('@sap/cds')
  const path = require('path')

  const { axios, POST } = cds.test(path.join(__dirname, '../resources/error-handling'))
  // Prevent axios from throwing errors for non 2xx status codes
  axios.defaults.validateStatus = false

  beforeAll(() => {
    cds.env.server.keep_error_stack = true
  })

  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    jest.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => jest.restoreAllMocks())

  const clientError = 'mutation { ValidationErrorsService { A { create(input: { id: 1 }) { id } } } }'
  const serverError = '{ CustomHandlerErrorsService { A { nodes { id } } } }'

  test.each([
    ['client errors', clientError],
    ['sanitized server errors', serverError]
  ])('stack trace is kept for %s', async (_, query) => {
    const response = await POST('/graphql', { query })
    const [error] = response.data.errors
    expect(error.extensions.stacktrace).toEqual(expect.arrayContaining([expect.any(String)]))
  })

  test('stack traces are kept for each of multiple errors, as in development', async () => {
    const query = 'mutation { ValidationErrorsService { B { create(input: { id: 1 }) { id } } } }'
    const response = await POST('/graphql', { query })
    const { extensions } = response.data.errors[0]
    expect(extensions).not.toHaveProperty('stacktrace')
    expect(extensions.details).toHaveLength(2)
    for (const detail of extensions.details)
      expect(detail.stacktrace).toEqual(expect.arrayContaining([expect.any(String)]))
  })

  test('stack trace is kept for errors raised by GraphQL', async () => {
    const response = await POST('/graphql', { query: '{ ValidationErrorsService { unknownField } }' })
    expect(response.data.errors[0].extensions.stacktrace).toEqual(expect.arrayContaining([expect.any(String)]))
  })

  test('sanitized server errors keep their generic message', async () => {
    const response = await POST('/graphql', { query: serverError })
    expect(response.data.errors[0]).toMatchObject({ message: 'Internal Server Error', extensions: { code: '500' } })
  })
})
