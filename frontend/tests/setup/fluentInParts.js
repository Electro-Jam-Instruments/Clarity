/**
 * THE REAL FLUENT LIBRARY, IN PARTS. Its two entry files load every component and
 * every icon there is, which takes seconds in each test file that draws a page. These
 * load a component's own package, or an icon's own file, when it is first used: the
 * same code, less of it. A name that is not found this way comes from the whole library.
 *
 *   jest.mock('@fluentui/react-components', () => require('../setup/fluentInParts').components)
 *   jest.mock('@fluentui/react-icons', () => require('../setup/fluentInParts').icons)
 */
const fs = require('fs')
const path = require('path')

const inParts = (load) => new Proxy({ __esModule: true }, {
  get: (known, name) => {
    if (typeof name === 'string' && !(name in known)) known[name] = load(name)
    return known[name]
  }
})

const ENTRY = require.resolve('@fluentui/react-components')
const text = fs.readFileSync(ENTRY, 'utf8')
const packages = Object.fromEntries([...text.matchAll(/(\w+) = require\("([^"]+)"\)/g)].map(m => [m[1], m[2]]))
const homes = Object.fromEntries([...text.matchAll(/get (\w+) \(\) \{\s*return (\w+)\.(\w+);/g)].map(m => [m[1], [packages[m[2]], m[3]]]))

export const components = inParts((name) => {
  const [home, its] = homes[name] ?? []
  return home
    ? require(require.resolve(home, { paths: [path.dirname(ENTRY)] }))[its]
    : jest.requireActual('@fluentui/react-components')[name]
})

export const icons = inParts((name) => {
  const file = name.replace(/\d*(Regular|Filled|Light|Color)$/, '').replace(/(?!^)([A-Z])/g, '-$1').toLowerCase()
  for (const part of [`svg/${file}`, 'utils', 'providers']) {
    try {
      const found = require(`@fluentui/react-icons/${part}`)[name]
      if (found) return found
    } catch { /* not a file of its own */ }
  }
  return jest.requireActual('@fluentui/react-icons')[name]
})
