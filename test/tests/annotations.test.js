describe('graphql - annotations', () => {
  const cds = require('@sap/cds')
  const path = require('path')
  const { gql } = require('../util')

  const { axios, POST } = cds.test(path.join(__dirname, '../resources/annotations'))
  // Prevent axios from throwing errors for non 2xx status codes
  axios.defaults.validateStatus = false

  describe('protocols annotations', () => {
    const path = '/custom-graphql-path'

    test('service not annotated is not served', async () => {
      const query = gql`
        {
          NotAnnotated {
            A {
              nodes {
                id
              }
            }
          }
        }
      `
      const response = await POST(path, { query })
      expect(response.data.errors[0].message).toMatch(/^Cannot query field "NotAnnotated" on type "Query"\./)
    })

    test('service annotated with "@protocol: \'none\'" is not served', async () => {
      const query = gql`
        {
          AnnotatedWithAtProtocolNone {
            A {
              nodes {
                id
              }
            }
          }
        }
      `
      const response = await POST(path, { query })
      expect(response.data.errors[0].message).toMatch(
        /^Cannot query field "AnnotatedWithAtProtocolNone" on type "Query"\./
      )
    })

    test('service annotated with non-GraphQL protocol is not served', async () => {
      const query = gql`
        {
          AnnotatedWithNonGraphQL {
            A {
              nodes {
                id
              }
            }
          }
        }
      `
      const response = await POST(path, { query })
      expect(response.data.errors[0].message).toMatch(/^Cannot query field "AnnotatedWithNonGraphQL" on type "Query"\./)
    })

    test('service annotated with @graphql is served at configured path', async () => {
      const query = gql`
        {
          AnnotatedWithAtGraphQL {
            A {
              nodes {
                id
              }
            }
          }
        }
      `
      const response = await POST(path, { query })
      expect(response.data).not.toHaveProperty('errors')
    })

    test('service annotated with "@protocol: \'graphql\'" is served at configured path', async () => {
      const query = gql`
        {
          AnnotatedWithAtProtocolString {
            A {
              nodes {
                id
              }
            }
          }
        }
      `
      const response = await POST(path, { query })
      expect(response.data).not.toHaveProperty('errors')
    })

    test('service annotated with "@protocol: [\'graphql\']" is served at configured path', async () => {
      const query = gql`
        {
          AnnotatedWithAtProtocolStringList {
            A {
              nodes {
                id
              }
            }
          }
        }
      `
      const response = await POST(path, { query })
      expect(response.data).not.toHaveProperty('errors')
    })

    test('service annotated with "@protocol: [{kind: \'graphql\'}]" is served at configured path', async () => {
      const query = gql`
        {
          AnnotatedWithAtProtocolObjectList {
            A {
              nodes {
                id
              }
            }
          }
        }
      `
      const response = await POST(path, { query })
      expect(response.data).not.toHaveProperty('errors')
    })

    test('service annotated with "@protocol: { graphql }" is served at configured path', async () => {
      const query = gql`
        {
          AnnotatedWithAtProtocolObjectWithKey {
            A {
              nodes {
                id
              }
            }
          }
        }
      `
      const response = await POST(path, { query })
      expect(response.data).not.toHaveProperty('errors')
    })

    test('service annotated with "@protocol: { graphql: \'dummy\' }" is served at configured path', async () => {
      const query = gql`
        {
          AnnotatedWithAtProtocolObjectWithKeyAndValue {
            A {
              nodes {
                id
              }
            }
          }
        }
      `
      const response = await POST(path, { query })
      expect(response.data).not.toHaveProperty('errors')
    })
  })

  describe('endpoints', () => {
    const graphql = '/custom-graphql-path'

    test('services are listed with the single GraphQL endpoint', () => {
      for (const name of ['AnnotatedWithAtGraphQL', 'AnnotatedWithAtProtocolString', 'AnnotatedWithODataAndGraphQL']) {
        expect(cds.services[name].endpoints).toContainEqual({ kind: 'graphql', path: graphql })
      }
    })

    test('endpoints of other protocols are unchanged', async () => {
      const { endpoints } = cds.services.AnnotatedWithODataAndGraphQL
      const odata = endpoints.find(ep => ep.kind === 'odata')
      expect(odata.path).not.toBe(graphql)
      expect((await axios.get(odata.path + '/A')).status).toBe(200)
    })

    test('the GraphQL endpoint serves the services', async () => {
      const query = gql`
        {
          AnnotatedWithODataAndGraphQL {
            A {
              nodes {
                id
              }
            }
          }
        }
      `
      const response = await POST(graphql, { query })
      expect(response.data).toEqual({ data: { AnnotatedWithODataAndGraphQL: { A: { nodes: [] } } } })
    })
  })
})
