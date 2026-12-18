describe('graphql - query limits rules', () => {
  const cds = require('@sap/cds')
  // Load @cap-js/graphql plugin to ensure .to.gql and .to.graphql compile targets are registered
  require('../../cds-plugin')
  const { parse, validate, GraphQLError } = require('graphql')
  const {
    DEFAULT_LIMITS,
    resolveLimits,
    getValidationRules,
    MaxFieldsRule,
    createSelectionSetAnalyzer,
    assertWithinLimits
  } = require('../../lib/limits')
  const enrich = require('../../lib/resolvers/parse/ast/enrich')
  const { models } = require('../resources')
  const { fakeInfoObject, gql, limitsQueries } = require('../util')

  let bookshopSchema

  beforeAll(async () => {
    const bookshopModel = models.find(m => m.name === 'bookshop-graphql')
    const csn = await cds.load(bookshopModel.files)
    bookshopSchema = cds.compile(csn).to.gql({ as: 'object' })
  })

  const _fragments = document =>
    Object.fromEntries(document.definitions.filter(d => d.kind === 'FragmentDefinition').map(f => [f.name.value, f]))

  const _analyze = (query, getFragment) => {
    const document = parse(query)
    const fragments = _fragments(document)
    getFragment ??= name => fragments[name]
    return createSelectionSetAnalyzer(getFragment)(document.definitions[0].selectionSet)
  }

  describe('configuration', () => {
    test('defaults apply if nothing is configured', () => {
      expect(resolveLimits()).toEqual(DEFAULT_LIMITS)
      expect(DEFAULT_LIMITS).toEqual({ depth: 20, aliases: 100, fields: 1000 })
    })

    test('configured limits override defaults individually', () => {
      expect(resolveLimits({ depth: 5 })).toEqual({ ...DEFAULT_LIMITS, depth: 5 })
    })

    test('each limit can be disabled individually', () => {
      expect(resolveLimits({ depth: false })).toEqual({ aliases: 100, fields: 1000 })
      expect(resolveLimits({ aliases: false })).toEqual({ depth: 20, fields: 1000 })
      expect(resolveLimits({ fields: false })).toEqual({ depth: 20, aliases: 100 })
    })

    test('all limits can be disabled at once', () => {
      expect(resolveLimits(false)).toEqual({})
      expect(getValidationRules(resolveLimits(false))).toEqual([])
    })

    test('null limits configuration applies the defaults', () => {
      expect(resolveLimits(null)).toEqual(DEFAULT_LIMITS)
      expect(resolveLimits({})).toEqual(DEFAULT_LIMITS)
    })

    // Only false disables a limit, so values like 0 or null cannot switch off a limit by accident
    test.each([0, null, -1, 1.5, '50', 'deep', true, NaN, Infinity, {}, []])(
      'invalid limit value %p is rejected instead of silently disabling the limit',
      value => {
        for (const name of ['depth', 'aliases', 'fields'])
          expect(() => resolveLimits({ [name]: value })).toThrow(
            new RegExp(`for cds\\.protocols\\.graphql\\.limits\\.${name}, expected a positive integer or false`)
          )
      }
    )

    test('unknown limits are rejected with the list of valid limits', () => {
      expect(() => resolveLimits({ detph: 50 })).toThrow(
        'Unknown limit cds.protocols.graphql.limits.detph, expected any of the keys depth, aliases, fields'
      )
    })

    // Inherited Object.prototype members must not pass as known limits, they would never be enforced
    test.each(['toString', 'constructor', 'hasOwnProperty', 'valueOf'])(
      'prototype key %p is rejected as unknown limit',
      name => {
        expect(() => resolveLimits({ [name]: 1 })).toThrow(`Unknown limit cds.protocols.graphql.limits.${name}`)
        expect(() => resolveLimits({ [name]: false })).toThrow(`Unknown limit cds.protocols.graphql.limits.${name}`)
      }
    )

    test('__proto__ key from a JSON configuration is rejected as unknown limit', () => {
      expect(() => resolveLimits(JSON.parse('{"__proto__": 1}'))).toThrow(
        'Unknown limit cds.protocols.graphql.limits.__proto__'
      )
    })

    test.each([true, 'off', 0, 100, []])('invalid limits configuration %p is rejected', value => {
      expect(() => resolveLimits(value)).toThrow(
        /for cds\.protocols\.graphql\.limits, expected false or an object with any of the keys depth, aliases, fields/
      )
    })
  })

  describe('analysis of documents', () => {
    test('depth, fields and aliases are counted through fragment spreads and inline fragments', () => {
      const result = _analyze(gql`
        {
          AdminService {
            ...ServiceFields
          }
        }

        fragment ServiceFields on AdminService {
          Books {
            nodes {
              ... on AdminService_Books {
                bookTitle: title
                ...BookFields
              }
            }
          }
        }

        fragment BookFields on AdminService_Books {
          author {
            authorName: name
          }
        }
      `)
      // AdminService > Books > nodes > author > authorName
      expect(result).toEqual({ depth: 5, fields: 6, aliases: 2 })
    })

    test('fragment cycles do not prevent termination of the analysis', () => {
      const result = _analyze(gql`
        {
          ...A
        }

        fragment A on Query {
          a {
            ...B
          }
        }

        fragment B on Query {
          b {
            ...A
          }
          ...Unknown
        }
      `)
      expect(result).toEqual({ depth: 2, fields: 2, aliases: 0 })
    })

    test('long fragment chains do not exceed the call stack', () => {
      let query = '{ ...F0 }'
      for (let i = 0; i < 5000; i++) query += ` fragment F${i} on Q { a { ...F${i + 1} } }`
      query += ' fragment F5000 on Q { b }'
      expect(_analyze(query)).toEqual({ depth: 5001, fields: 5001, aliases: 0 })
    })

    test('exponential fragment expansion is computed with work linear in the document size', () => {
      const query = limitsQueries.fragmentBomb(50)
      const fragments = _fragments(parse(query))
      let lookups = 0
      const result = _analyze(query, name => (lookups++, fragments[name]))
      expect(result.fields).toBeGreaterThan(2 ** 50)
      // Every fragment spread is resolved once when its selection set is entered and once when it is combined,
      // whereas expanding the document would resolve 2^50 spreads
      const spreads = query.match(/\.\.\.F/g).length
      expect(lookups).toBeLessThanOrEqual(2 * spreads)
    })
  })

  describe('validation rules', () => {
    test('all enabled limits share one fragment analysis', () => {
      const query = limitsQueries.fragmentBomb(2)
      const document = parse(query)
      const fragments = _fragments(document)
      let lookups = 0
      const errors = []
      const context = {
        getFragment: name => (lookups++, fragments[name]),
        reportError: error => errors.push(error)
      }
      const rules = getValidationRules({ depth: 5, aliases: 5, fields: 12 })
      expect(rules).toHaveLength(1)

      const visitor = rules[0](context)
      expect(visitor.OperationDefinition(document.definitions[0])).toBe(false)
      expect(errors).toHaveLength(3)
      // One analysis resolves each spread once on entry and once when combining its selection set
      const spreads = query.match(/\.\.\.F/g).length
      expect(lookups).toBe(2 * spreads)
    })

    test('all exceeded limits produce validation errors', () => {
      const document = parse(limitsQueries.fragmentBomb(2))
      const errors = validate(bookshopSchema, document, getValidationRules({ depth: 5, aliases: 5, fields: 12 }))
      expect(errors).toHaveLength(3)
      expect(errors[0].message).toMatch(/maximum depth of 5 \(found 6\)/)
      expect(errors[1].message).toMatch(/maximum of 5 aliases \(found 6\)/)
      expect(errors[2].message).toMatch(/maximum of 12 fields after fragment expansion \(found 13\)/)
    })

    test('queries at all configured limits pass validation', () => {
      const document = parse(limitsQueries.fragmentBomb(2))
      const errors = validate(bookshopSchema, document, getValidationRules({ depth: 6, aliases: 6, fields: 13 }))
      expect(errors).toEqual([])
    })

    test('field limit alone rejects a fragment bomb', () => {
      // Expanding 2^30 paths would not finish within the test timeout
      const document = parse(limitsQueries.fragmentBomb(30))
      const errors = validate(bookshopSchema, document, [MaxFieldsRule(1000)])
      expect(errors).toHaveLength(1)
      expect(errors[0].message).toMatch(/maximum of 1000 fields after fragment expansion/)
    })

    test('each operation of a document is validated separately', () => {
      const document = parse(`
        query Shallow { AdminService { Genres { nodes { ID } } } }
        query Deep ${limitsQueries.nested(6)}
      `)
      const errors = validate(bookshopSchema, document, getValidationRules({ depth: 5 }))
      expect(errors).toHaveLength(1)
      expect(errors[0].message).toMatch(/maximum depth of 5 \(found 6\)/)
      expect(errors[0].locations).toEqual([{ line: 3, column: 9 }])
    })
  })

  describe('adapter guard for documents that bypassed validation', () => {
    test('fragment expansion beyond the limits throws before the document is expanded', () => {
      // Expanding 2^30 paths would not finish within the test timeout
      const info = fakeInfoObject(parse(limitsQueries.fragmentBomb(30)), bookshopSchema, 'Query')
      expect(() => enrich(info)).toThrow(GraphQLError)
      expect(() => enrich(info, { aliases: 100 })).toThrow(/maximum of 100 aliases/)
      expect(() => enrich(info, { fields: 1000 })).toThrow(/maximum of 1000 fields after fragment expansion/)
      expect(() => enrich(info, { depth: 20 })).toThrow(/maximum depth of 20 \(found 34\)/)
    })

    // Validation reports fragment cycles, but the guard also covers documents that skipped it,
    // where substituting a cyclic fragment would recurse without end
    test.each([
      ['direct', 'fragment Loop on AdminService_Genres { parent { ...Loop } }', 'Loop'],
      ['self', 'fragment Loop on AdminService_Genres { ID ...Loop }', 'Loop'],
      [
        'indirect',
        'fragment Loop on AdminService_Genres { parent { ...Other } } fragment Other on AdminService_Genres { ID parent { ...Loop } }',
        'Loop'
      ]
    ])('%s fragment cycle is rejected', (_, fragments, name) => {
      const document = parse(`{ AdminService { Genres { nodes { ...Loop } } } } ${fragments}`)
      const info = fakeInfoObject(document, bookshopSchema, 'Query')
      const message = `Query contains a cycle of fragment spreads through fragment "${name}".`
      expect(() => assertWithinLimits(info.fieldNodes, info.fragments, DEFAULT_LIMITS)).toThrow(
        new GraphQLError(message)
      )
      // Also when all limits are disabled, as the cycle would still prevent termination
      expect(() => assertWithinLimits(info.fieldNodes, info.fragments, {})).toThrow(message)
      expect(() => enrich(info, {})).toThrow(message)
    })

    test('documents within the limits are expanded', () => {
      const info = fakeInfoObject(parse(limitsQueries.fragmentBomb(2)), bookshopSchema, 'Query')
      expect(() => enrich(info)).not.toThrow()
    })
  })
})
