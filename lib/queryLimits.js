const cds = require('@sap/cds')
const {
  GraphQLError,
  Kind,
  getNamedType,
  getNullableType,
  isListType,
  versionInfo,
  getOperationAST,
  isAbstractType,
  isEnumType,
  isInputObjectType,
  isInterfaceType,
  isObjectType,
  SchemaMetaFieldDef,
  TypeMetaFieldDef,
  TypeNameMetaFieldDef
} = require('graphql')
const { ARGS, CONNECTION_FIELDS } = require('./constants')
const { gqlName } = require('./utils')

// The standard introspection query of graphql 17 has a depth of 15 and 230 fields.
// A cost of 10^8 admits a root connection with one nested to-many level, both without top,
// but rejects a second nested level, as each unpaged level multiplies the estimate by the page size of 1000.
const DEFAULT_LIMITS = { depth: 20, aliases: 100, fields: 1000, cost: 100_000_000 }

const LIMIT_DESCRIPTIONS = {
  depth: max => `maximum depth of ${max}`,
  aliases: max => `maximum of ${max} aliases`,
  fields: max => `maximum of ${max} fields after fragment expansion`,
  cost: max => `maximum estimated cost of ${max}`
}

// Stable codes let operators tell which limit was exceeded without logging the request
const LIMIT_CODES = {
  depth: 'QUERY_LIMIT_DEPTH',
  aliases: 'QUERY_LIMIT_ALIASES',
  fields: 'QUERY_LIMIT_FIELDS',
  cost: 'QUERY_LIMIT_COST'
}

const LIMIT_HINTS = {
  cost: 'Paging nested to-many selections with top lowers the estimated cost. '
}

const _EMPTY = { depth: 0, fields: 0, aliases: 0, cost: 0, listCost: 0 }

const _validPageSize = n => Number.isSafeInteger(n) && n > 0

/**
 * Page sizes of an entity with the precedence of the CAP runtime: entity, service, `cds.query.limit`.
 * `pageSize` is assumed for connections without a positive `top`, and falls back to 1000 if paging is disabled,
 * as an unbounded page size would reject every nested connection.
 * `maxPageSize` is the page size up to which the runtime caps `top` of root reads, `Infinity` if paging is disabled.
 */
const _pageSizesOf = entity => {
  const env = cds.env.query?.limit ?? {}
  const service = entity?._service
  const max = entity?.['@cds.query.limit.max'] ?? service?.['@cds.query.limit.max'] ?? env.max ?? 1000
  const _default =
    entity?.['@cds.query.limit.default'] ??
    entity?.['@cds.query.limit'] ??
    service?.['@cds.query.limit.default'] ??
    service?.['@cds.query.limit'] ??
    env.default
  const maxPageSize = _validPageSize(max) ? max : Infinity
  if (_validPageSize(_default) && _default <= maxPageSize) return { pageSize: _default, maxPageSize }
  return { pageSize: Number.isFinite(maxPageSize) ? maxPageSize : 1000, maxPageSize }
}

const defaultPageSize = () => _pageSizesOf().pageSize
const maxPageSize = () => _pageSizesOf().maxPageSize

// Keyed by schema like the limits, with the page sizes per name of the entity's object type
const _schemaPageSizes = new WeakMap()
const bindPageSizes = (schema, services) => {
  const pageSizes = new Map()
  for (const service of Object.values(services ?? {}))
    for (const entity of Object.values(service.reflect?.(d => d.is_entity) ?? {}))
      pageSizes.set(gqlName(entity.name), _pageSizesOf(entity))
  _schemaPageSizes.set(schema, pageSizes)
}

const _variableValues = info =>
  // graphql@17 nests coerced runtime variable values under `.coerced`; graphql@16 exposes them directly
  versionInfo.major >= 17 ? info.variableValues?.coerced : info.variableValues

// Without a prototype, so that fields named like Object.prototype members, e.g. toString, are not mistaken for meta fields
const _META_FIELDS = Object.assign(Object.create(null), {
  [SchemaMetaFieldDef.name]: SchemaMetaFieldDef,
  [TypeMetaFieldDef.name]: TypeMetaFieldDef,
  [TypeNameMetaFieldDef.name]: TypeNameMetaFieldDef
})

// Meta fields are not part of getFields(), but their types are needed to analyze introspection selections
const fieldDefinition = (type, name) => {
  if (!type) return
  if (_META_FIELDS[name]) return _META_FIELDS[name]
  const fields = type.getFields?.()
  return fields && Object.hasOwn(fields, name) ? fields[name] : undefined
}

/**
 * Number of items of the introspection lists, as their size depends on the schema instead of a page size.
 * Below `__Schema.types`, the lists of every type are read, so the average size times the number of types is their
 * total size. Elsewhere, e.g. below `__type` or `__Field.type`, a single type is read, which can have the largest size.
 */
const _introspectionListSizes = new WeakMap()
const _sizes = (carriers, count) => {
  let total = 0
  let maximum = 0
  for (const carrier of carriers) {
    const n = count(carrier)
    total += n
    if (n > maximum) maximum = n
  }
  return { average: Math.max(1, Math.ceil(total / Math.max(1, carriers.length))), maximum: Math.max(1, maximum) }
}
const _introspectionListSizesOf = schema => {
  if (!_introspectionListSizes.has(schema)) {
    const types = Object.values(schema.getTypeMap())
    const directives = schema.getDirectives()
    const withFields = types.filter(t => isObjectType(t) || isInterfaceType(t))
    const fields = withFields.flatMap(t => Object.values(t.getFields()))
    const lists = {
      '__Type.fields': _sizes(withFields, t => Object.keys(t.getFields()).length),
      '__Type.inputFields': _sizes(types.filter(isInputObjectType), t => Object.keys(t.getFields()).length),
      '__Type.enumValues': _sizes(types.filter(isEnumType), t => t.getValues().length),
      '__Type.interfaces': _sizes(withFields, t => t.getInterfaces().length),
      '__Type.possibleTypes': _sizes(types.filter(isAbstractType), t => schema.getPossibleTypes(t).length),
      '__Field.args': _sizes(fields, f => f.args.length)
    }
    const _of = kind => Object.fromEntries(Object.entries(lists).map(([key, sizes]) => [key, sizes[kind]]))
    const fixed = {
      '__Schema.types': Math.max(1, types.length),
      '__Schema.directives': Math.max(1, directives.length),
      // Directives are only reachable via __Schema.directives
      '__Directive.args': _sizes(directives, d => d.args.length).average
    }
    _introspectionListSizes.set(schema, {
      all: Object.assign(Object.create(null), fixed, _of('average')),
      single: Object.assign(Object.create(null), fixed, _of('maximum'))
    })
  }
  return _introspectionListSizes.get(schema)
}

// Service types are the types of the root fields, their connections are read as root reads
const _serviceTypes = new WeakMap()
const _serviceTypesOf = schema => {
  if (!schema) return new Set()
  if (!_serviceTypes.has(schema)) {
    const types = new Set()
    for (const rootType of [schema.getQueryType(), schema.getMutationType(), schema.getSubscriptionType()])
      for (const field of Object.values(rootType?.getFields() ?? {})) types.add(getNamedType(field.type))
    _serviceTypes.set(schema, types)
  }
  return _serviceTypes.get(schema)
}

// Types of the entities below the mutation's service types, whose create and update return lists of results
const _mutationTypes = new WeakMap()
const _mutationTypesOf = schema => {
  if (!schema) return new Set()
  if (!_mutationTypes.has(schema)) {
    const types = new Set()
    for (const service of Object.values(schema.getMutationType()?.getFields() ?? {}))
      for (const entity of Object.values(getNamedType(service.type).getFields?.() ?? {}))
        types.add(getNamedType(entity.type))
    _mutationTypes.set(schema, types)
  }
  return _mutationTypes.get(schema)
}

/**
 * Returns a function that computes depth, number of fields, number of aliases and estimated cost of a selection set,
 * as if all fragment spreads were substituted by their fragment's selections.
 * Results are memoized per selection set, so the cost is linear in the size of the document,
 * even if the expanded document is exponentially larger.
 * `onCycle` is called with every fragment spread that closes a fragment cycle, which counts as empty.
 *
 * The cost counts every field once per object it is read for: the items of a list are multiplied by
 * the page size of the enclosing connection, i.e. its `top` argument if that is a positive integer,
 * and otherwise `pageSize`. Like the CAP runtime, `top` of root reads is capped at `maxPageSize`,
 * whereas nested connections are not capped. Without `schema`, no field is known to be a connection or list.
 * `variables` resolve `top` arguments given as variables, which otherwise count as `pageSize`.
 */
const createSelectionSetAnalyzer = (
  getFragment,
  onCycle,
  { schema, pageSize = defaultPageSize(), maxPageSize: max = maxPageSize(), variables } = {}
) => {
  const memo = new Map()
  const serviceTypes = _serviceTypesOf(schema)
  const mutationTypes = _mutationTypesOf(schema)
  const entityPageSizes = schema && _schemaPageSizes.get(schema)
  const introspectionListSizes = schema ? _introspectionListSizesOf(schema) : { all: {}, single: {} }
  // Every selection set has exactly one parent type: its field's type, its type condition or the enclosing type
  const types = new Map()

  // Selection sets are analyzed per key: the selection set itself, or a key for reading all types of the schema,
  // so a fragment is analyzed at most twice and the analysis stays linear in the size of the document
  const allTypesKeys = new WeakMap()
  const _key = (selectionSet, allTypes) => {
    if (!allTypes) return selectionSet
    if (!allTypesKeys.has(selectionSet)) allTypesKeys.set(selectionSet, { selectionSet })
    return allTypesKeys.get(selectionSet)
  }
  const _selectionSetOf = key => key.selectionSet ?? key
  const _readsAllTypes = key => key.selectionSet !== undefined

  const _nestedReadsAllTypes = (selection, parentType, allTypes) => {
    if (selection.kind !== Kind.FIELD) return allTypes
    const name = `${parentType?.name}.${selection.name.value}`
    return name === '__Schema.types' || (allTypes && name === '__Type.fields')
  }

  const _nestedKey = (selection, parentType, allTypes) => {
    const selectionSet =
      selection.kind === Kind.FRAGMENT_SPREAD ? getFragment(selection.name.value)?.selectionSet : selection.selectionSet
    return selectionSet && _key(selectionSet, _nestedReadsAllTypes(selection, parentType, allTypes))
  }

  const _nestedType = (selection, fragment, parentType) => {
    if (selection.kind === Kind.FIELD) {
      const definition = fieldDefinition(parentType, selection.name.value)
      return definition && getNamedType(definition.type)
    }
    const typeCondition = (fragment ?? selection).typeCondition
    return typeCondition ? schema?.getType(typeCondition.name.value) : parentType
  }

  const _variable = name => (variables && Object.hasOwn(variables, name) ? variables[name] : undefined)

  const _isConnection = type => type?.name.endsWith('_connection') && fieldDefinition(type, CONNECTION_FIELDS.nodes)

  // Entity-specific page sizes of the connection's or list's entity, if the schema was served by the adapter
  const _pageSizesFor = definition => {
    let type = getNamedType(definition.type)
    if (_isConnection(type)) type = getNamedType(fieldDefinition(type, CONNECTION_FIELDS.nodes).type)
    return entityPageSizes?.get(type?.name) ?? { pageSize, maxPageSize: max }
  }

  // The runtime pages root reads only, so an entity's small page size must not lower the estimate of nested reads
  const _pageSize = (definition, field, parentType) => {
    if (!definition?.args?.some(arg => arg.name === ARGS.top)) return 1
    const value = field.arguments?.find(arg => arg.name.value === ARGS.top)?.value
    let top
    if (value?.kind === Kind.INT) top = Number(value.value)
    else if (value?.kind === Kind.VARIABLE) top = _variable(value.name.value)
    const sizes = _pageSizesFor(definition)
    // Missing, zero or negative values do not bound the result below the page size
    const isRoot = serviceTypes.has(parentType)
    if (_validPageSize(top)) return isRoot ? Math.min(top, sizes.maxPageSize) : top
    return isRoot ? sizes.pageSize : Math.max(sizes.pageSize, pageSize)
  }

  // Results of create and update are not paged, other lists outside of connections are structured elements
  const _listSize = (definition, parentType) =>
    mutationTypes.has(parentType) ? Math.max(_pageSizesFor(definition).pageSize, pageSize) : 1

  const _combine = key => {
    const parentType = types.get(key)
    const allTypes = _readsAllTypes(key)
    const listSizes = allTypes ? introspectionListSizes.all : introspectionListSizes.single
    // `cost` excludes the cost of list fields, which is kept in `listCost` to be multiplied by the page size
    const result = { depth: 0, fields: 0, aliases: 0, cost: 0, listCost: 0 }
    for (const selection of _selectionSetOf(key).selections) {
      const nestedKey = _nestedKey(selection, parentType, allTypes)
      // Missing in memo only for unknown fragments and fragment cycles
      const nested = (nestedKey && memo.get(nestedKey)) || _EMPTY
      const isField = selection.kind === Kind.FIELD
      result.depth = Math.max(result.depth, nested.depth + (isField ? 1 : 0))
      result.fields += nested.fields + (isField ? 1 : 0)
      result.aliases += nested.aliases + (isField && selection.alias ? 1 : 0)
      if (isField) {
        const definition = fieldDefinition(parentType, selection.name.value)
        const items = nested.cost + _pageSize(definition, selection, parentType) * nested.listCost
        const introspectionListSize = definition && listSizes[`${parentType.name}.${definition.name}`]
        const isList = definition && isListType(getNullableType(definition.type))
        if (introspectionListSize) result.cost += 1 + introspectionListSize * items
        else if (isList && _isConnection(parentType)) result.listCost += 1 + items
        else if (isList) result.cost += 1 + _listSize(definition, parentType) * items
        else result.cost += 1 + items
      } else {
        result.cost += nested.cost
        result.listCost += nested.listCost
      }
    }
    return result
  }

  // Iterative post-order traversal, as long fragment chains would exceed the call stack if done recursively
  return (selectionSet, parentType) => {
    if (!types.has(selectionSet)) types.set(selectionSet, parentType)
    const stack = [selectionSet]
    const inProgress = new Set()
    while (stack.length) {
      const current = stack[stack.length - 1]
      if (memo.has(current)) {
        stack.pop()
      } else if (!inProgress.has(current)) {
        inProgress.add(current)
        const currentType = types.get(current)
        for (const selection of _selectionSetOf(current).selections) {
          const fragment = selection.kind === Kind.FRAGMENT_SPREAD ? getFragment(selection.name.value) : undefined
          const selectionSet = fragment ? fragment.selectionSet : selection.selectionSet
          if (!selectionSet) continue
          const nested = _key(selectionSet, _nestedReadsAllTypes(selection, currentType, _readsAllTypes(current)))
          if (memo.has(nested)) continue
          if (!types.has(nested)) types.set(nested, _nestedType(selection, fragment, currentType))
          // Selection sets in progress are exactly the ancestors of the current one
          if (inProgress.has(nested)) onCycle?.(selection)
          else stack.push(nested)
        }
      } else {
        memo.set(current, _combine(current))
        inProgress.delete(current)
        stack.pop()
      }
    }
    const { depth, fields, aliases, cost, listCost } = memo.get(selectionSet)
    return { depth, fields, aliases, cost: cost + listCost }
  }
}

const limitExceededMessage = (name, max, actual) =>
  `Query exceeds the ${LIMIT_DESCRIPTIONS[name](max)} (found ${actual}). ` +
  (LIMIT_HINTS[name] ?? '') +
  `The limit can be configured via cds.protocols.graphql.limits.${name}.`

const limitExceededError = (name, max, actual, nodes) =>
  new GraphQLError(limitExceededMessage(name, max, actual), { nodes, extensions: { code: LIMIT_CODES[name] } })

// Integer variables of a request are the same before and after coercion, unless coercion fails anyway
const _requestVariables = (operation, inputs) => {
  // Without a prototype, so that variables named like __proto__ are kept
  const variables = Object.create(null)
  for (const { variable, defaultValue } of operation.variableDefinitions ?? []) {
    const name = variable.name.value
    if (inputs && Object.hasOwn(inputs, name)) variables[name] = inputs[name]
    else if (defaultValue?.kind === Kind.INT) variables[name] = Number(defaultValue.value)
  }
  return variables
}

/**
 * `request` with `operationName` and `variableValues` of a request restricts the analysis to the operation that is
 * executed and resolves its variables, so that it is rejected during validation instead of during execution.
 * Without `request`, or if the executed operation is ambiguous, all operations are analyzed without variables.
 */
const _limitRule = (limits, request) => context => {
  // Fragment cycles are reported by graphql-js' NoFragmentCyclesRule
  const schema = context.getSchema?.()
  const executed = request && getOperationAST(context.getDocument(), request.operationName)
  const analyze = createSelectionSetAnalyzer(fragmentName => context.getFragment(fragmentName), undefined, {
    schema,
    variables: executed ? _requestVariables(executed, request.variableValues) : undefined
  })
  return {
    OperationDefinition(operation) {
      if (executed && operation !== executed) return false
      const actual = analyze(operation.selectionSet, schema?.getRootType(operation.operation))
      for (const [name, max] of Object.entries(limits)) {
        if (actual[name] > max) context.reportError(limitExceededError(name, max, actual[name], operation))
      }
      // Subtree has already been analyzed
      return false
    }
  }
}

const MaxDepthRule = max => _limitRule({ depth: max })
const MaxAliasesRule = max => _limitRule({ aliases: max })
const MaxFieldsRule = max => _limitRule({ fields: max })
const MaxCostRule = max => _limitRule({ cost: max })

const RULES = { depth: MaxDepthRule, aliases: MaxAliasesRule, fields: MaxFieldsRule, cost: MaxCostRule }
const LIMIT_NAMES = Object.keys(RULES).join(', ')

/**
 * Resolves the configured limits against the defaults.
 * `limits: false` disables all limits, `false` for a single limit disables that limit.
 * Invalid values throw instead of silently disabling a limit.
 */
const resolveLimits = configured => {
  if (configured === false) return {}
  if (configured != null && (typeof configured !== 'object' || Array.isArray(configured)))
    throw new Error(
      `Invalid value ${JSON.stringify(configured)} for cds.protocols.graphql.limits, ` +
        `expected false or an object with any of the keys ${LIMIT_NAMES}`
    )
  const limits = {}
  for (const [name, limit] of Object.entries({ ...DEFAULT_LIMITS, ...configured })) {
    if (!Object.hasOwn(RULES, name))
      throw new Error(`Unknown limit cds.protocols.graphql.limits.${name}, expected any of the keys ${LIMIT_NAMES}`)
    if (limit === false) continue
    if (!Number.isSafeInteger(limit) || limit <= 0)
      throw new Error(
        `Invalid value ${JSON.stringify(limit)} for cds.protocols.graphql.limits.${name}, expected a positive integer or false`
      )
    limits[name] = limit
  }
  return limits
}

const getValidationRules = (limits, request) => (Object.keys(limits).length ? [_limitRule(limits, request)] : [])

// Keyed by schema instead of passed via the context value, which users can replace with their own
const _schemaLimits = new WeakMap()
const bindLimits = (schema, limits) => _schemaLimits.set(schema, limits)
// Schemas not served by the adapter, e.g. generated via generateSchema4, have no bound limits and no configuration,
// so the estimated cost, which depends on the page sizes of the served services, is not enforced for them
const UNBOUND_LIMITS = { depth: DEFAULT_LIMITS.depth, aliases: DEFAULT_LIMITS.aliases, fields: DEFAULT_LIMITS.fields }
const limitsOf = schema => _schemaLimits.get(schema) ?? UNBOUND_LIMITS

// Analyses per execution, keyed by its variable values, as all root fields of an operation share them
const _operationAnalyses = new WeakMap()

const _analyzeOperation = info => {
  const onCycle = spread => {
    // Fragment substitution would not terminate
    throw new GraphQLError(`Query contains a cycle of fragment spreads through fragment "${spread.name.value}".`, {
      nodes: spread
    })
  }
  const analyze = () =>
    createSelectionSetAnalyzer(
      name => (Object.hasOwn(info.fragments, name) ? info.fragments[name] : undefined),
      onCycle,
      {
        schema: info.schema,
        variables: _variableValues(info)
      }
    )(info.operation?.selectionSet ?? { selections: info.fieldNodes }, info.parentType)

  const key = info.variableValues
  if (!info.operation || typeof key !== 'object' || key === null) return analyze()
  let analyses = _operationAnalyses.get(key)
  if (!analyses) _operationAnalyses.set(key, (analyses = new WeakMap()))
  if (!analyses.has(info.operation)) analyses.set(info.operation, analyze())
  return analyses.get(info.operation)
}

/**
 * Throws if the operation of the resolved root field exceeds the limits once fragments are expanded
 * and variables are resolved. The whole operation is checked, as root fields that are each within the limits
 * can exceed them together.
 * Guards the adapter's own fragment substitution and variables for documents that did not pass the validation rules
 * with the variables of the request. Every root resolver throws, so such a document gets one error per root field.
 */
const assertWithinLimits = (info, limits = limitsOf(info.schema)) => {
  const actual = _analyzeOperation(info)
  for (const name in limits) {
    if (actual[name] > limits[name]) throw limitExceededError(name, limits[name], actual[name], info.fieldNodes)
  }
}

module.exports = {
  DEFAULT_LIMITS,
  LIMIT_CODES,
  MaxDepthRule,
  MaxAliasesRule,
  MaxFieldsRule,
  MaxCostRule,
  createSelectionSetAnalyzer,
  defaultPageSize,
  maxPageSize,
  fieldDefinition,
  resolveLimits,
  getValidationRules,
  assertWithinLimits,
  bindLimits,
  bindPageSizes,
  limitsOf
}
