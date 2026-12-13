const { GraphQLError, Kind } = require('graphql')

// The standard introspection query of graphql 17 has a depth of 15 and 230 fields
const DEFAULT_LIMITS = { depth: 20, aliases: 100, fields: 1000 }

const LIMIT_DESCRIPTIONS = {
  depth: max => `maximum depth of ${max}`,
  aliases: max => `maximum of ${max} aliases`,
  fields: max => `maximum of ${max} fields after fragment expansion`
}

const _EMPTY = { depth: 0, fields: 0, aliases: 0 }

/**
 * Returns a function that computes depth, number of fields and number of aliases of a selection set,
 * as if all fragment spreads were substituted by their fragment's selections.
 * Results are memoized per selection set, so the cost is linear in the size of the document,
 * even if the expanded document is exponentially larger.
 */
const createSelectionSetAnalyzer = getFragment => {
  const memo = new Map()

  const _nestedSelectionSet = selection => {
    if (selection.kind === Kind.FRAGMENT_SPREAD) return getFragment(selection.name.value)?.selectionSet
    return selection.selectionSet
  }

  const _combine = selectionSet => {
    const result = { depth: 0, fields: 0, aliases: 0 }
    for (const selection of selectionSet.selections) {
      const nestedSelectionSet = _nestedSelectionSet(selection)
      // Missing in memo only for fragment cycles, which graphql-js validation reports separately
      const nested = (nestedSelectionSet && memo.get(nestedSelectionSet)) || _EMPTY
      const isField = selection.kind === Kind.FIELD
      result.depth = Math.max(result.depth, nested.depth + (isField ? 1 : 0))
      result.fields += nested.fields + (isField ? 1 : 0)
      result.aliases += nested.aliases + (isField && selection.alias ? 1 : 0)
    }
    return result
  }

  // Iterative post-order traversal, as long fragment chains would exceed the call stack if done recursively
  return selectionSet => {
    const stack = [selectionSet]
    const inProgress = new Set()
    while (stack.length) {
      const current = stack[stack.length - 1]
      if (memo.has(current)) {
        stack.pop()
      } else if (!inProgress.has(current)) {
        inProgress.add(current)
        for (const selection of current.selections) {
          const nested = _nestedSelectionSet(selection)
          if (nested && !memo.has(nested) && !inProgress.has(nested)) stack.push(nested)
        }
      } else {
        memo.set(current, _combine(current))
        inProgress.delete(current)
        stack.pop()
      }
    }
    return memo.get(selectionSet)
  }
}

const limitExceededMessage = (name, max, actual) =>
  `Query exceeds the ${LIMIT_DESCRIPTIONS[name](max)} (found ${actual}). ` +
  `The limit can be configured via cds.protocols.graphql.limits.${name}.`

const _limitRule = (name, max) => context => {
  const analyze = createSelectionSetAnalyzer(fragmentName => context.getFragment(fragmentName))
  return {
    OperationDefinition(operation) {
      const actual = analyze(operation.selectionSet)[name]
      if (actual > max)
        context.reportError(new GraphQLError(limitExceededMessage(name, max, actual), { nodes: operation }))
      // Subtree has already been analyzed
      return false
    }
  }
}

const MaxDepthRule = max => _limitRule('depth', max)
const MaxAliasesRule = max => _limitRule('aliases', max)
const MaxFieldsRule = max => _limitRule('fields', max)

const RULES = { depth: MaxDepthRule, aliases: MaxAliasesRule, fields: MaxFieldsRule }

const _isDisabled = limit => limit === false || limit === null || limit === 0

/**
 * Resolves the configured limits against the defaults.
 * `limits: false` disables all limits, `false` for a single limit disables that limit.
 * Invalid values throw instead of silently disabling a limit.
 */
const resolveLimits = configured => {
  if (configured === false) return {}
  const limits = {}
  for (const [name, limit] of Object.entries({ ...DEFAULT_LIMITS, ...configured })) {
    if (!(name in RULES) || _isDisabled(limit)) continue
    const max = Number(limit)
    if (typeof limit === 'boolean' || !Number.isSafeInteger(max) || max <= 0)
      throw new Error(
        `Invalid value ${JSON.stringify(limit)} for cds.protocols.graphql.limits.${name}, expected a positive integer or false`
      )
    limits[name] = max
  }
  return limits
}

const getValidationRules = limits => Object.entries(limits).map(([name, max]) => RULES[name](max))

/**
 * Throws if the selections of the given field nodes exceed the limits once fragments are expanded.
 * Guards the adapter's own fragment substitution for documents that did not pass the validation rules.
 */
const assertWithinLimits = (fieldNodes, fragments, limits) => {
  const actual = createSelectionSetAnalyzer(name => fragments[name])({ selections: fieldNodes })
  for (const name in limits) {
    if (actual[name] > limits[name])
      throw new GraphQLError(limitExceededMessage(name, limits[name], actual[name]), { nodes: fieldNodes })
  }
}

module.exports = {
  DEFAULT_LIMITS,
  MaxDepthRule,
  MaxAliasesRule,
  MaxFieldsRule,
  createSelectionSetAnalyzer,
  resolveLimits,
  getValidationRules,
  assertWithinLimits
}
