// Babel plugin (test-only): replace `import.meta` with `{ env: {} }`.
//
// Vite code uses `import.meta.env.VITE_*`, but under jest/babel the files are
// transformed to CommonJS where `import.meta` is a SyntaxError. Swapping it for an
// empty-env object lets those modules load; the values are undefined in tests, so
// code falls back to its defaults (e.g. the default server port / no auth token).
module.exports = function transformImportMetaEnv({ types: t }) {
  return {
    name: 'transform-import-meta-env',
    visitor: {
      MetaProperty(path) {
        const node = path.node
        if (node.meta && node.meta.name === 'import' && node.property && node.property.name === 'meta') {
          path.replaceWith(
            t.objectExpression([
              t.objectProperty(t.identifier('env'), t.objectExpression([]))
            ])
          )
        }
      }
    }
  }
}
