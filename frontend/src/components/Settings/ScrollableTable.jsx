// frontend/src/components/Settings/ScrollableTable.jsx
//
// A SETTINGS TABLE THAT NEVER CUTS ANYTHING OFF (2026-10-23). Columns size to
// their content (no squeezing into equal widths, which made long addresses run
// into the next column), long text wraps at any character, and when the table
// is wider than the screen it scrolls sideways.
//
// ONE TAB STOP, ARROWS INSIDE (Brett, 2026-10-23: "the table takes focus").
// Fluent's grid keyboard navigation: Tab lands in the table once - on the cell
// you were last on - the arrow keys move cell to cell, Home and End along a
// row, and Tab leaves. A cell holding a button is reached as that button; a
// text cell (TextCell) takes focus itself, so a screen reader in focus mode
// reads it with its column. The scroll box is NOT a tab stop: moving to a cell
// scrolls it into view.

import { Table, TableCell, tokens, useArrowNavigationGroup, useFocusableGroup } from '@fluentui/react-components'

// Every cell is a grid cell (Fluent's grid example; jsdom and some screen
// readers do not infer it from the grid).

/** A cell holding one control (or nothing): the control is the stop. */
export function ActionCell(props) {
  return <TableCell role="gridcell" {...props} />
}

/** A cell of plain text: reachable with the arrow keys like the buttons. */
export function TextCell(props) {
  return <TableCell role="gridcell" tabIndex={0} {...props} />
}

/**
 * A cell holding several controls (a form, a list with buttons). The arrow keys
 * stop on the cell; Enter goes in, Tab moves between its controls, Escape comes
 * back out to the cell. Fluent's pattern for grouped content in a grid.
 */
export function GroupCell(props) {
  const group = useFocusableGroup({ tabBehavior: 'limited-trap-focus' })
  return <TableCell role="gridcell" tabIndex={0} {...group} {...props} />
}

export function ScrollableTable({ label, minWidth = 720, style, children }) {
  const grid = useArrowNavigationGroup({ axis: 'grid', memorizeCurrent: true })
  return (
    <div style={{ overflowX: 'auto', maxWidth: '100%', paddingBottom: tokens.spacingVerticalXS, ...style }}>
      <Table {...grid} role="grid" aria-label={label} size="small" style={{ tableLayout: 'auto', width: '100%', minWidth }}>
        {children}
      </Table>
    </div>
  )
}

export default ScrollableTable
