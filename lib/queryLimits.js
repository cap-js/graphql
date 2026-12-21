const cds = require('@sap/cds')
const {
  GraphQLError,
  Kind,
  getNamedType,
  getNullableType,
  isListType,
  versionInfo,
  SchemaMetaFieldDef,
  TypeMetaFieldDef,
  TypeNameMetaFieldDef
} = require('graphql')
const { ARGS } = require('./constants')

// The standard introspection query of graphql 17 has a depth of 15 and 230 fields.
// A cost of 10^11 admits a root connection with two nested to-many levels that are not paged with top,
// but rejects a third one, as each unpaged level multiplies the estimate by the page size of 1000.
const DEFAULT_LIMITS = { depth: 20, aliases: 100, fields: 1000, cost: 100_000_000_000 }

const LIMIT_DESCRIPTIONS = {
  depth: max => `maximum depth of ${max}`,
  aliases: max => `maximum of ${max} aliases`,
  fields: max => `maximum of ${max} fields after fragment expansion`,
  cost: max => `maximum estimated cost of ${max}`
}

const LIMIT_HINTS = {
  cost: 'Paging nested to-many selections with top lowers the estimated cost. '
}

const _EMPTY = { depth: 0, fields: 0, aliases: 0, cost: 0, listCost: 0 }

/**
 * Page size assumed for connections without a positive `top`, aligned with the paging of the CAP runtime.
 * Falls back to 1000 if paging is disabled, as an unbounded page size would reject every nested connection.
 */
const _validPageSize = n => Number.isSafeInteger(n) && n > 0
const defaultPageSize = () => {
  const { default: _default, max } = cds.env.query?.limit ?? {}
  if (_validPageSize(_default) && !(_validPageSize(max) && _default > max)) return _default
  return _validPageSize(max) ? max : 1000
}

/** Page size up to which the CAP runtime caps `top` of root reads, `Infinity` if paging is disabled */
const maxPageSize = () => {
  const { max } = cds.env.query?.limit ?? {}
  return _validPageSize(max) ? max : Infinity
}

const _variableValues = info =>
  // graphql@17 nests coerced runtime variable values under `.coerced`; graphql@16 exposes them directly
  versionInfo.major >= 17 ? info.variableValues?.coerced : info.variableValues

const _META_FIELDS = {
  [SchemaMetaFieldDef.name]: SchemaMetaFieldDef,
  [TypeMetaFieldDef.name]: TypeMetaFieldDef,
  [TypeNameMetaFieldDef.name]: TypeNameMetaFieldDef
}

// Meta fields are not part of getFields(), but their types are needed to analyze introspection selections
const fieldDefinition = (type, name) => (type ? (_META_FIELDS[name] ?? type.getFields?.()[name]) : undefined)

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
  // Every selection set has exactly one parent type: its field's type, its type condition or the enclosing type
  const types = new Map()

  const _nestedSelectionSet = selection => {
    if (selection.kind === Kind.FRAGMENT_SPREAD) return getFragment(selection.name.value)?.selectionSet
    return selection.selectionSet
  }

  const _nestedType = (selection, fragment, parentType) => {
    if (selection.kind === Kind.FIELD) {
      const definition = fieldDefinition(parentType, selection.name.value)
      return definition && getNamedType(definition.type)
    }
    const typeCondition = (fragment ?? selection).typeCondition
    return typeCondition ? schema?.getType(typeCondition.name.value) : parentType
  }

  const _pageSize = (definition, field, parentType) => {
    if (!definition?.args?.some(arg => arg.name === ARGS.top)) return 1
    const value = field.arguments?.find(arg => arg.name.value === ARGS.top)?.value
    let top
    if (value?.kind === Kind.INT) top = Number(value.value)
    else if (value?.kind === Kind.VARIABLE) top = variables?.[value.name.value]
    // Missing, zero or negative values do not bound the result below the page size
    if (!_validPageSize(top)) return pageSize
    return serviceTypes.has(parentType) ? Math.min(top, max) : top
  }

  const _combine = selectionSet => {
    const parentType = types.get(selectionSet)
    // `cost` excludes the cost of list fields, which is kept in `listCost` to be multiplied by the page size
    const result = { depth: 0, fields: 0, aliases: 0, cost: 0, listCost: 0 }
    for (const selection of selectionSet.selections) {
      const nestedSelectionSet = _nestedSelectionSet(selection)
      // Missing in memo only for unknown fragments and fragment cycles
      const nested = (nestedSelectionSet && memo.get(nestedSelectionSet)) || _EMPTY
      const isField = selection.kind === Kind.FIELD
      result.depth = Math.max(result.depth, nested.depth + (isField ? 1 : 0))
      result.fields += nested.fields + (isField ? 1 : 0)
      result.aliases += nested.aliases + (isField && selection.alias ? 1 : 0)
      if (isField) {
        const definition = fieldDefinition(parentType, selection.name.value)
        const cost = 1 + nested.cost + _pageSize(definition, selection, parentType) * nested.listCost
        if (definition && isListType(getNullableType(definition.type))) result.listCost += cost
        else result.cost += cost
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
        for (const selection of current.selections) {
          const fragment = selection.kind === Kind.FRAGMENT_SPREAD ? getFragment(selection.name.value) : undefined
          const nested = fragment ? fragment.selectionSet : selection.selectionSet
          if (!nested || memo.has(nested)) continue
          if (!types.has(nested)) types.set(nested, _nestedType(selection, fragment, types.get(current)))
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

const _limitRule = limits => context => {
  // Fragment cycles are reported by graphql-js' NoFragmentCyclesRule
  const schema = context.getSchema?.()
  const analyze = createSelectionSetAnalyzer(fragmentName => context.getFragment(fragmentName), undefined, { schema })
  return {
    OperationDefinition(operation) {
      const actual = analyze(operation.selectionSet, schema?.getRootType(operation.operation))
      for (const [name, max] of Object.entries(limits)) {
        if (actual[name] > max)
          context.reportError(new GraphQLError(limitExceededMessage(name, max, actual[name]), { nodes: operation }))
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

const getValidationRules = limits => (Object.keys(limits).length ? [_limitRule(limits)] : [])

// Keyed by schema instead of passed via the context value, which users can replace with their own
const _schemaLimits = new WeakMap()
const bindLimits = (schema, limits) => _schemaLimits.set(schema, limits)
// Schemas not served by the adapter, e.g. generated via generateSchema4, have no bound limits
const limitsOf = schema => _schemaLimits.get(schema) ?? DEFAULT_LIMITS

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
    createSelectionSetAnalyzer(name => info.fragments[name], onCycle, {
      schema: info.schema,
      variables: _variableValues(info)
    })(info.operation?.selectionSet ?? { selections: info.fieldNodes }, info.parentType)

  const key = info.variableValues
  if (!info.operation || typeof key !== 'object' || key === null) return analyze()
  let analyses = _operationAnalyses.get(key)
  if (!analyses) _operationAnalyses.set(key, (analyses = new WeakMap()))
  if (!analyses.has(info.operation)) analyses.set(info.operation, analyze())
  return analyses.get(info.operation)
}

/**
 * Throws if the operation of the resolved root field exceeds the limits once fragments are expanded
 * and variables are resolved. The whole operation is checked, as validation could not resolve variables
 * and root fields that are each within the limits can exceed them together.
 * Guards the adapter's own fragment substitution for documents that did not pass the validation rules.
 */
const assertWithinLimits = (info, limits = limitsOf(info.schema)) => {
  const actual = _analyzeOperation(info)
  for (const name in limits) {
    if (actual[name] > limits[name])
      throw new GraphQLError(limitExceededMessage(name, limits[name], actual[name]), { nodes: info.fieldNodes })
  }
}

module.exports = {
  DEFAULT_LIMITS,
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
  limitsOf
}
