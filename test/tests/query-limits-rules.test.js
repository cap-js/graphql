describe('graphql - query limits rules', () => {
  const cds = require('@sap/cds')
  // Load @cap-js/graphql plugin to ensure .to.gql and .to.graphql compile targets are registered
  require('../../cds-plugin')
  const { parse, validate, buildSchema, getIntrospectionQuery, getNamedType, GraphQLError } = require('graphql')
  const {
    DEFAULT_LIMITS,
    resolveLimits,
    getValidationRules,
    MaxFieldsRule,
    MaxCostRule,
    createSelectionSetAnalyzer,
    defaultPageSize,
    maxPageSize,
    fieldDefinition,
    bindPageSizes,
    bindLimits,
    limitsOf,
    assertWithinLimits
  } = require('../../lib/queryLimits')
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
      expect(DEFAULT_LIMITS).toEqual({ depth: 20, aliases: 100, fields: 1000, cost: 100_000_000 })
    })

    test('configured limits override defaults individually', () => {
      expect(resolveLimits({ depth: 5 })).toEqual({ ...DEFAULT_LIMITS, depth: 5 })
    })

    test('each limit can be disabled individually', () => {
      const { depth, aliases, fields, cost } = DEFAULT_LIMITS
      expect(resolveLimits({ depth: false })).toEqual({ aliases, fields, cost })
      expect(resolveLimits({ aliases: false })).toEqual({ depth, fields, cost })
      expect(resolveLimits({ fields: false })).toEqual({ depth, aliases, cost })
      expect(resolveLimits({ cost: false })).toEqual({ depth, aliases, fields })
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
        for (const name of ['depth', 'aliases', 'fields', 'cost'])
          expect(() => resolveLimits({ [name]: value })).toThrow(
            new RegExp(`for cds\\.protocols\\.graphql\\.limits\\.${name}, expected a positive integer or false`)
          )
      }
    )

    test('unknown limits are rejected with the list of valid limits', () => {
      expect(() => resolveLimits({ detph: 50 })).toThrow(
        'Unknown limit cds.protocols.graphql.limits.detph, expected any of the keys depth, aliases, fields, cost'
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
        /for cds\.protocols\.graphql\.limits, expected false or an object with any of the keys depth, aliases, fields, cost/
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
      // Without a schema, no field is known to be a connection, so each field costs 1
      expect(result).toEqual({ depth: 5, fields: 6, aliases: 2, cost: 6 })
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
      expect(result).toEqual({ depth: 2, fields: 2, aliases: 0, cost: 2 })
    })

    test('long fragment chains do not exceed the call stack', () => {
      let query = '{ ...F0 }'
      for (let i = 0; i < 5000; i++) query += ` fragment F${i} on Q { a { ...F${i + 1} } }`
      query += ' fragment F5000 on Q { b }'
      expect(_analyze(query)).toEqual({ depth: 5001, fields: 5001, aliases: 0, cost: 5001 })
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

  describe('estimated cost', () => {
    const _cost = (query, options) => {
      const document = parse(query)
      const fragments = _fragments(document)
      const analyze = createSelectionSetAnalyzer(name => fragments[name], undefined, {
        schema: bookshopSchema,
        ...options
      })
      return analyze(document.definitions[0].selectionSet, bookshopSchema.getQueryType()).cost
    }

    test('connection items are multiplied by the page size, the connection fields themselves are not', () => {
      // AdminService + Books + totalCount + 1000 * (nodes + ID + title)
      expect(_cost('{ AdminService { Books { totalCount nodes { ID title } } } }')).toBe(3 + 1000 * 3)
    })

    test('literal top lowers the cost', () => {
      expect(_cost('{ AdminService { Books(top: 10) { totalCount nodes { ID title } } } }')).toBe(3 + 10 * 3)
    })

    test('nested to-many selections multiply', () => {
      const query = '{ AdminService { Authors { nodes { name books { nodes { title } } } } } }'
      // Each author costs nodes + name + books + 1000 * (nodes + title)
      expect(_cost(query)).toBe(2 + 1000 * (3 + 1000 * 2))
      expect(_cost(query, { pageSize: 10 })).toBe(2 + 10 * (3 + 10 * 2))
    })

    test('to-one associations do not multiply', () => {
      const query = '{ AdminService { Books(top: 1) { nodes { author { name } genre { parent { name } } } } } }'
      // nodes + author + name + genre + parent + name
      expect(_cost(query)).toBe(2 + 1 * 6)
    })

    test.each([
      ['missing', ''],
      ['zero', '(top: 0)'],
      ['negative', '(top: -5)'],
      ['null', '(top: null)'],
      ['variable', '(top: $top)']
    ])('%s top counts as the page size', (_, args) => {
      const query = `query ($top: Int) { AdminService { Books${args} { nodes { title } } } }`
      expect(_cost(query)).toBe(2 + 1000 * 2)
    })

    test('variables resolve top if their values are known', () => {
      const query =
        'query ($top: Int) { AdminService { Books(top: 1) { nodes { genre { children(top: $top) { nodes { name } } } } } } }'
      // AdminService + Books + nodes + genre + children + top * (nodes + name)
      expect(_cost(query, { variables: { top: 5 } })).toBe(5 + 5 * 2)
      // Nested connections are not capped at the page size, so larger values count as they are
      expect(_cost(query, { variables: { top: 5000 } })).toBe(5 + 5000 * 2)
      expect(_cost(query, { variables: { top: -1 } })).toBe(5 + 1000 * 2)
      expect(_cost(query, { variables: {} })).toBe(5 + 1000 * 2)
    })

    test('top of root reads is capped at the maximum page size like in the runtime', () => {
      expect(_cost('{ AdminService { Books(top: 5000) { nodes { title } } } }')).toBe(2 + 1000 * 2)
      expect(_cost('{ AdminService { Books(top: 5000) { nodes { title } } } }', { maxPageSize: 2000 })).toBe(
        2 + 2000 * 2
      )
      expect(
        _cost('query ($top: Int) { AdminService { Books(top: $top) { nodes { title } } } }', {
          variables: { top: 5000 }
        })
      ).toBe(2 + 1000 * 2)
      // Paging disabled
      expect(_cost('{ AdminService { Books(top: 5000) { nodes { title } } } }', { maxPageSize: Infinity })).toBe(
        2 + 5000 * 2
      )
    })

    test('aliases, fragment spreads and inline fragments are counted where they are spread', () => {
      const query = gql`
        {
          AdminService {
            a: Books(top: 2) {
              ...Page
            }
            b: Books(top: 3) {
              ...Page
            }
            ... on AdminService {
              c: Books(top: 4) {
                nodes {
                  ... on AdminService_Books {
                    title
                  }
                }
              }
            }
          }
        }

        fragment Page on AdminService_Books_connection {
          totalCount
          nodes {
            ...BookFields
          }
        }

        fragment BookFields on AdminService_Books {
          ID
          title
        }
      `
      // The same fragment is multiplied by the page size of each connection it is spread into
      const a = 2 + 2 * 3
      const b = 2 + 3 * 3
      const c = 1 + 4 * 2
      expect(_cost(query)).toBe(1 + a + b + c)
    })

    test('meta fields resolve to their introspection types', () => {
      const queryType = bookshopSchema.getQueryType()
      expect(getNamedType(fieldDefinition(queryType, '__schema').type)).toBe(bookshopSchema.getType('__Schema'))
      expect(getNamedType(fieldDefinition(queryType, '__type').type)).toBe(bookshopSchema.getType('__Type'))
      expect(fieldDefinition(queryType, 'AdminService')).toBe(queryType.getFields().AdminService)
    })

    test('introspection lists of all types count by their average size, of single types by their largest size', () => {
      const types = Object.values(bookshopSchema.getTypeMap())
      const fieldCounts = types.filter(t => t.getFields && t.getInterfaces).map(t => Object.keys(t.getFields()).length)
      const average = Math.ceil(fieldCounts.reduce((sum, n) => sum + n, 0) / fieldCounts.length)
      const maximum = fieldCounts.reduce((max, n) => Math.max(max, n), 0)
      // __schema + types + number of types * (name + fields + average number of fields * name)
      expect(_cost('{ __schema { types { name fields { name } } } }')).toBe(2 + types.length * (2 + average))
      expect(_cost('{ __type(name: "AdminService_Books") { fields { name } } }')).toBe(2 + maximum)
      // The types of fields are single types, also below __Schema.types
      expect(_cost('{ __schema { types { fields { type { fields { name } } } } } }')).toBe(
        2 + types.length * (1 + average * (2 + maximum))
      )
    })

    const _nestedFields = levels => `${'fields { type { '.repeat(levels)}name${' } }'.repeat(levels)}`

    test('nested introspection lists multiply', () => {
      const _errors = query => validate(bookshopSchema, parse(query), getValidationRules(DEFAULT_LIMITS))
      // About 7.7 * 10^7 for 5 levels and 1.2 * 10^9 for 6 levels below all types
      expect(_errors(`{ __schema { types { ${_nestedFields(5)} } } }`)).toEqual([])
      expect(_errors(`{ __schema { types { ${_nestedFields(6)} } } }`)).toEqual([
        expect.objectContaining({
          message: expect.stringMatching(/maximum estimated cost of 100000000 \(found 1\d{9}\)/)
        })
      ])
      // About 2.4 * 10^7 for 6 levels and 3.7 * 10^8 for 7 levels below a single type
      expect(_errors(`{ __type(name: "AdminService_Books") { ${_nestedFields(6)} } }`)).toEqual([])
      expect(_errors(`{ __type(name: "AdminService_Books") { ${_nestedFields(7)} } }`)).toHaveLength(1)
    })

    test('nested introspection of a type with many fields is rejected', () => {
      const associations = Array.from({ length: 50 }, (_, i) => `n${i} : Association to Node;`).join(' ')
      const csn = cds.compile(`@graphql service Graph { entity Node { key ID : Integer; ${associations} } }`)
      const schema = cds.compile(csn).to.gql({ as: 'object' })
      const _errors = levels =>
        validate(
          schema,
          parse(`{ __type(name: "Graph_Node") { ${_nestedFields(levels)} } }`),
          getValidationRules(DEFAULT_LIMITS)
        )
      // About 1.4 * 10^7 for 4 levels and 7.0 * 10^8 for 5 levels
      expect(_errors(4)).toEqual([])
      expect(_errors(5)).toHaveLength(1)
    })

    const _introspectionCost = schema => {
      const document = parse(getIntrospectionQuery())
      expect(validate(schema, document, getValidationRules(DEFAULT_LIMITS))).toEqual([])
      const fragments = _fragments(document)
      return createSelectionSetAnalyzer(name => fragments[name], undefined, { schema })(
        document.definitions[0].selectionSet,
        schema.getQueryType()
      ).cost
    }

    test('standard introspection query is far below the default maximum cost', () => {
      // About 10^5 for the 142 types of the bookshop schema
      expect(_introspectionCost(bookshopSchema)).toBeLessThan(1_000_000)
    })

    test('standard introspection query of a large schema is within the default maximum cost', () => {
      const elements = Array.from({ length: 49 }, (_, i) => `e${i} : String;`).join(' ')
      const entities = Array.from({ length: 500 }, (_, i) => `entity E${i} { key ID : Integer; ${elements} }`)
      const schema = cds
        .compile(cds.compile(`@graphql service Large { ${entities.join('\n')} }`))
        .to.gql({ as: 'object' })
      expect(Object.keys(schema.getTypeMap()).length).toBeGreaterThan(3000)
      // About 1.1 * 10^7 for 500 entities with 50 elements each
      expect(_introspectionCost(schema)).toBeLessThan(DEFAULT_LIMITS.cost / 5)
    })

    test('fields named like Object.prototype members are resolved from the schema', async () => {
      const csn = cds.compile(`
        @graphql service ProtoService {
          entity constructor { key ID : Integer; toString : Composition of many valueOf on toString.up = $self; }
          entity valueOf { key ID : Integer; up : Association to constructor; name : String; }
        }
      `)
      const schema = cds.compile(csn).to.gql({ as: 'object' })
      const document = parse('{ ProtoService { constructor { nodes { toString { nodes { name } } } } } }')
      const { cost } = createSelectionSetAnalyzer(() => {}, undefined, { schema })(
        document.definitions[0].selectionSet,
        schema.getQueryType()
      )
      // ProtoService + constructor + 1000 * (nodes + toString + 1000 * (nodes + name))
      expect(cost).toBe(2 + 1000 * (2 + 1000 * 2))
      expect(fieldDefinition(schema.getType('ProtoService_valueOf'), 'toString')).toBeUndefined()
      expect(fieldDefinition(schema.getType('ProtoService_valueOf'), 'constructor')).toBeUndefined()
    })

    test('page sizes of entities apply like in the runtime', () => {
      const csn = cds.compile(`
        @graphql service PagedService {
          entity Large @(cds.query.limit: { default: 20, max: 5000 }) {
            key ID : Integer;
            items : Composition of many Small on items.up = $self;
          }
          entity Small @(cds.query.limit: 5) { key ID : Integer; up : Association to Large; name : String; }
        }
      `)
      const linked = cds.linked(csn)
      const schema = cds.compile(csn).to.gql({ as: 'object' })
      // Like the services served by the adapter
      const entities = linked.definitions['PagedService'].entities
      bindPageSizes(schema, { PagedService: { reflect: filter => Object.values(entities).filter(filter) } })
      const _paged = query => {
        const document = parse(query)
        return createSelectionSetAnalyzer(() => {}, undefined, { schema })(
          document.definitions[0].selectionSet,
          schema.getQueryType()
        ).cost
      }
      // PagedService + Large + page size * (nodes + ID)
      expect(_paged('{ PagedService { Large { nodes { ID } } } }')).toBe(2 + 20 * 2)
      expect(_paged('{ PagedService { Large(top: 4000) { nodes { ID } } } }')).toBe(2 + 4000 * 2)
      expect(_paged('{ PagedService { Large(top: 9000) { nodes { ID } } } }')).toBe(2 + 5000 * 2)
      // Without a max, the global max applies
      expect(_paged('{ PagedService { Small { nodes { ID } } } }')).toBe(2 + 5 * 2)
      expect(_paged('{ PagedService { Small(top: 4000) { nodes { ID } } } }')).toBe(2 + 1000 * 2)
      // Nested reads are not paged by the runtime, so a smaller page size of the entity does not apply
      expect(_paged('{ PagedService { Large(top: 1) { nodes { items { nodes { name } } } } } }')).toBe(
        2 + 1 * (2 + 1000 * 2)
      )
    })

    test('list results of mutations are multiplied by the page size', () => {
      const document = parse(
        'mutation { AdminService { Books { create(input: { ID: 1 }) { ID author { books { nodes { title } } } } } } }'
      )
      const { cost } = createSelectionSetAnalyzer(() => {}, undefined, { schema: bookshopSchema })(
        document.definitions[0].selectionSet,
        bookshopSchema.getMutationType()
      )
      // AdminService + Books + create + 1000 * (ID + author + books + 1000 * (nodes + title))
      expect(cost).toBe(3 + 1000 * (3 + 1000 * 2))
    })

    test('other lists outside of connections count once', () => {
      const schema = buildSchema('type Query { things: [Thing] } type Thing { name: String parts: [Thing] }')
      const document = parse('{ things { name parts { name } } }')
      const { cost } = createSelectionSetAnalyzer(() => {}, undefined, { schema })(
        document.definitions[0].selectionSet,
        schema.getQueryType()
      )
      expect(cost).toBe(4)
    })

    test('page size follows cds.env.query.limit', () => {
      const { limit } = cds.env.query
      try {
        expect(defaultPageSize()).toBe(1000)
        expect(maxPageSize()).toBe(1000)
        cds.env.query.limit = { default: 50, max: 200 }
        expect(defaultPageSize()).toBe(50)
        expect(maxPageSize()).toBe(200)
        cds.env.query.limit = { default: 500, max: 200 }
        expect(defaultPageSize()).toBe(200)
        // Paging disabled
        cds.env.query.limit = { max: false }
        expect(defaultPageSize()).toBe(1000)
        expect(maxPageSize()).toBe(Infinity)
      } finally {
        cds.env.query.limit = limit
      }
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
      expect(errors.map(e => e.extensions.code)).toEqual([
        'QUERY_LIMIT_DEPTH',
        'QUERY_LIMIT_ALIASES',
        'QUERY_LIMIT_FIELDS'
      ])
    })

    test('only the executed operation is checked if it is known', () => {
      const document = parse(`query Small { AdminService { Genres(top: 1) { nodes { ID } } } }
        query Large ${limitsQueries.nestedToMany(3)}`)
      const _errors = request => validate(bookshopSchema, document, getValidationRules(DEFAULT_LIMITS, request))
      expect(_errors({ operationName: 'Small' })).toEqual([])
      expect(_errors({ operationName: 'Large' })).toHaveLength(1)
      // Without request or operation name, every operation is checked
      expect(_errors()).toHaveLength(1)
      expect(_errors({})).toHaveLength(1)
    })

    test('variables named like Object.prototype members are resolved during validation', () => {
      const query = gql`
        query ($__proto__: Int = 1) {
          AdminService {
            Authors {
              nodes {
                books(top: $__proto__) {
                  nodes {
                    title
                  }
                }
              }
            }
          }
        }
      `
      // AdminService + Authors + 1000 * (nodes + books + 1 * (nodes + title)), unlike 2002002 for a page of books
      const rules = request => getValidationRules({ cost: 4002 }, request)
      expect(validate(bookshopSchema, parse(query), rules({ variableValues: {} }))).toEqual([])
      const variableValues = JSON.parse('{ "__proto__": 1 }')
      expect(validate(bookshopSchema, parse(query), rules({ variableValues }))).toEqual([])
      expect(
        validate(bookshopSchema, parse(query), getValidationRules({ cost: 4001 }, { variableValues }))
      ).toHaveLength(1)
    })

    test('variables of the executed operation are resolved during validation', () => {
      const query = `
        query Paged($top: Int) ${limitsQueries.nestedToMany(1).replace('books {', 'books(top: $top) {')}
        query Defaulted($top: Int = 100000) ${limitsQueries.nestedToMany(1).replace('books {', 'books(top: $top) {')}
      `
      const _errors = request => validate(bookshopSchema, parse(query), getValidationRules(DEFAULT_LIMITS, request))
      // Without the request, variables count as the page size
      expect(_errors()).toEqual([])
      expect(_errors({ operationName: 'Paged', variableValues: { top: 10 } })).toEqual([])
      let errors = _errors({ operationName: 'Paged', variableValues: { top: 100000 } })
      expect(errors).toHaveLength(1)
      expect(errors[0].message).toMatch(/maximum estimated cost of 100000000 \(found 200002002\)/)
      expect(errors[0].extensions.code).toBe('QUERY_LIMIT_COST')
      expect(errors[0].locations).toEqual([{ line: 2, column: 9 }])
      // Default values apply if the variable is not given
      errors = _errors({ operationName: 'Defaulted', variableValues: {} })
      expect(errors).toHaveLength(1)
      expect(errors[0].locations).toEqual([{ line: 3, column: 9 }])
      expect(_errors({ operationName: 'Defaulted', variableValues: { top: 10 } })).toEqual([])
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

    test('nested to-many selections beyond the maximum cost are rejected', () => {
      const _errors = (levels, limits = DEFAULT_LIMITS) =>
        validate(bookshopSchema, parse(limitsQueries.nestedToMany(levels)), getValidationRules(limits))
      let errors = _errors(3)
      expect(errors).toHaveLength(1)
      expect(errors[0].message).toMatch(
        /maximum estimated cost of 100000000 \(found 2003003002002\)\. Paging nested to-many selections with top/
      )
      // A root connection with two unpaged nested to-many levels
      errors = _errors(2)
      expect(errors).toHaveLength(1)
      expect(errors[0].message).toMatch(/maximum estimated cost of 100000000 \(found 2003002002\)/)
      expect(_errors(2, resolveLimits({ cost: 3_000_000_000 }))).toEqual([])
      // A root connection with one unpaged nested to-many level
      expect(
        validate(bookshopSchema, parse(limitsQueries.nestedToMany(1)), [MaxCostRule(DEFAULT_LIMITS.cost)])
      ).toEqual([])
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
      expect(() => assertWithinLimits(info, { aliases: 100 })).toThrow(/maximum of 100 aliases/)
      expect(() => assertWithinLimits(info, { fields: 1000 })).toThrow(
        /maximum of 1000 fields after fragment expansion/
      )
      expect(() => assertWithinLimits(info, { depth: 20 })).toThrow(/maximum depth of 20 \(found 34\)/)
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
      expect(() => assertWithinLimits(info)).toThrow(new GraphQLError(message))
      // Also when all limits are disabled, as the cycle would still prevent termination
      expect(() => assertWithinLimits(info, {})).toThrow(message)
      expect(() => enrich(info)).toThrow(message)
    })

    test('variables are resolved to check the cost of the document', () => {
      // Passes validation, where top: $top counts as the page size of 1000
      const query = `query ($top: Int) ${limitsQueries.nestedToMany(1).replace('books {', 'books(top: $top) {')}`
      expect(validate(bookshopSchema, parse(query), getValidationRules(DEFAULT_LIMITS))).toEqual([])
      let info = fakeInfoObject(parse(query), bookshopSchema, 'Query', { top: 100_000 })
      expect(() => assertWithinLimits(info, DEFAULT_LIMITS)).toThrow(
        /maximum estimated cost of 100000000 \(found 200002002\)/
      )
      expect(() => assertWithinLimits(info, DEFAULT_LIMITS)).toThrow(
        expect.objectContaining({ extensions: expect.objectContaining({ code: 'QUERY_LIMIT_COST' }) })
      )
      info = fakeInfoObject(parse(query), bookshopSchema, 'Query', { top: 10 })
      expect(() => assertWithinLimits(info)).not.toThrow()
    })

    test('root fields are checked together with the variable values of the operation', () => {
      const query = count => gql`
        query ($top: Int) {
          AdminService {
            ${Array.from({ length: count }, (_, i) => `a${i}: Authors { ...Nested }`).join(' ')}
          }
        }
        fragment Nested on AdminService_Authors_connection {
          nodes { books(top: $top) { nodes { title } } }
        }
      `
      // Validation counts $top as the page size of 1000
      expect(validate(bookshopSchema, parse(query(40)), getValidationRules(DEFAULT_LIMITS))).toEqual([])
      // Each alias costs about 4 * 10^6 with top: 2000, which is within the limit for a single one
      let info = fakeInfoObject(parse(query(1)), bookshopSchema, 'Query', { top: 2000 })
      expect(() => assertWithinLimits(info)).not.toThrow()
      // but not for 40 of them, even if checked from a single root field
      info = fakeInfoObject(parse(query(40)), bookshopSchema, 'Query', { top: 2000 })
      expect(() => assertWithinLimits(info, DEFAULT_LIMITS)).toThrow(
        /maximum estimated cost of 100000000 \(found 160080041\)/
      )
    })

    test('the operation is analyzed once per execution', () => {
      const document = parse(gql`
        {
          a: AdminService {
            Genres {
              ...G
            }
          }
          b: AdminService {
            Genres {
              ...G
            }
          }
        }
        fragment G on AdminService_Genres_connection {
          nodes {
            ID
          }
        }
      `)
      const info = fakeInfoObject(document, bookshopSchema, 'Query')
      let lookups = 0
      info.fragments = new Proxy(info.fragments, { get: (target, name) => (lookups++, target[name]) })
      const [a, b] = info.fieldNodes
      assertWithinLimits({ ...info, fieldNodes: [a] })
      const lookupsOfOneAnalysis = lookups
      expect(lookupsOfOneAnalysis).toBeGreaterThan(0)
      // Another root field of the same execution, i.e. with the same variable values, reuses the analysis
      assertWithinLimits({ ...info, fieldNodes: [b] })
      expect(lookups).toBe(lookupsOfOneAnalysis)
      // Another execution has its own variable values
      assertWithinLimits({ ...info, fieldNodes: [a], variableValues: { ...info.variableValues } })
      expect(lookups).toBe(2 * lookupsOfOneAnalysis)
    })

    test('cost is only enforced for schemas served by the adapter', async () => {
      // Schemas generated without the adapter, e.g. via generateSchema4, have no configured limits
      const info = fakeInfoObject(parse(limitsQueries.nestedToMany(3)), bookshopSchema, 'Query')
      expect(limitsOf(bookshopSchema)).toEqual({ depth: 20, aliases: 100, fields: 1000 })
      expect(() => assertWithinLimits(info)).not.toThrow()
      const csn = await cds.load(models.find(m => m.name === 'bookshop-graphql').files)
      const servedSchema = cds.compile(csn).to.gql({ as: 'object' })
      bindLimits(servedSchema, resolveLimits())
      expect(() => assertWithinLimits({ ...info, schema: servedSchema })).toThrow(/maximum estimated cost of 100000000/)
    })

    test('documents within the limits are expanded', () => {
      const info = fakeInfoObject(parse(limitsQueries.fragmentBomb(2)), bookshopSchema, 'Query')
      expect(() => enrich(info)).not.toThrow()
    })
  })
})
