import React, { useSyncExternalStore } from 'react'
import {
  Menu,
  MenuTrigger,
  MenuPopover,
  MenuList,
  MenuItemRadio,
  ToolbarButton,
  makeStyles
} from '@fluentui/react-components'
import { Gauge24Regular } from '@fluentui/react-icons'
import { effortLevelsForModel, getEffortLabel } from '../../../../shared/config/effort.js'
import {
  getEffortsForModel,
  subscribeToModelCatalog,
  getModelCatalogVersion
} from '../../services/modelCatalog.js'
import { useEscapeOwner } from '../../hooks/useEscapeOwner.js'

const useStyles = makeStyles({
  container: {
    display: 'flex',
    alignItems: 'center'
  }
})

// Effort selector — mirrors ModelSwitcher. 'default' lets the model pick its own
// effort (no --effort flag). 'Ultracode' (xhigh + dynamic workflows) is only shown on
// xhigh-capable models. The choice is stored and applies on the NEXT session start
// (effort is a launch-time setting, not changeable live).
// lockedReason: run on another Clarity server, which owns its settings (rc20) - disabled, reachable, says why.
export const EffortSwitcher = ({ currentEffort, onEffortChange, disabled, lockedReason = null, currentModel, sessionType, serverUrl }) => {
  const classes = useStyles()
  // This menu handles Escape itself (close a level, focus back on what opened
  // it) and CLAIMS it from the global shortcut — targeted to this control,
  // see utils/escapeOwnership.js.
  const escape = useEscapeOwner()
  // Re-renders when a catalog arrives, so the levels correct themselves the
  // moment the agent's own answer lands — same subscription the model picker uses.
  useSyncExternalStore(subscribeToModelCatalog, getModelCatalogVersion, getModelCatalogVersion)
  // The MODEL's levels, as the agent itself gave them. Null means "it did not
  // say", and the helper offers the plain levels rather than an empty menu.
  const levels = effortLevelsForModel(getEffortsForModel(sessionType, currentModel, serverUrl))

  const handleSelect = (event, data) => {
    const newEffort = data.checkedItems?.[0]
    if (newEffort && newEffort !== currentEffort) {
      onEffortChange(newEffort)
    }
  }

  return (
    <div className={classes.container}>
      <Menu checkedValues={{ effort: [currentEffort] }} onCheckedValueChange={handleSelect} onOpenChange={escape.onOpenChange}>
        <MenuTrigger disableButtonEnhancement>
          <ToolbarButton
            icon={<Gauge24Regular />}
            {...escape.triggerProps}
            aria-label={`Select effort, current: ${getEffortLabel(currentEffort)}`}
            aria-description={lockedReason || undefined}
            disabled={disabled}
            disabledFocusable={!disabled && !!lockedReason}
            title={lockedReason || 'Select reasoning effort'}
          />
        </MenuTrigger>
        <MenuPopover {...escape.popoverProps}>
          <MenuList>
            {levels.map(level => (
              <MenuItemRadio key={level.id} name="effort" value={level.id}>
                {level.label}
              </MenuItemRadio>
            ))}
          </MenuList>
        </MenuPopover>
      </Menu>
    </div>
  )
}

export default EffortSwitcher
