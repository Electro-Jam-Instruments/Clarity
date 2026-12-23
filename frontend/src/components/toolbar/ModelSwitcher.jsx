import React, { useEffect, useSyncExternalStore } from 'react'
import {
  Menu,
  MenuTrigger,
  MenuPopover,
  MenuList,
  MenuItem,
  MenuItemRadio,
  MenuDivider,
  MenuGroupHeader,
  ToolbarButton,
  Button,
  makeStyles
} from '@fluentui/react-components'
import { Brain24Regular } from '@fluentui/react-icons'
import { announce as announceToLiveRegion } from '../../services/liveRegion.js'
import { SESSION_TYPES, getAgentDisplayName } from '@shared/config/sessionTypes.js'
import {
  getModelsForSessionType,
  getModelShortName,
  noModelsReason,
  savedModelGoneSentence,
  subscribeToModelCatalog,
  getModelCatalogVersion,
  refreshModelCatalog
} from '../../services/modelCatalog.js'
import {
  agentNeedsAttention,
  isAgentOfferable,
  subscribeToAgents,
  getAgentsVersion,
  refreshAgents
} from '../../services/agents.js'
import { buildModelTree, nodeContains } from '../../utils/modelTree.js'
import { useEscapeOwner } from '../../hooks/useEscapeOwner.js'

// Each "no models, and why" already said, by server, agent and reason - so it is
// said ONCE, not on every render or every open of the menu (review H2).
const saidNoModels = new Set()
// Each project's saved model said to be no longer offered, by server, project
// and saved model: said once on this page, and again only for another model.
const saidGone = new Set()

const useStyles = makeStyles({
  container: {
    display: 'flex',
    alignItems: 'center'
  }
})

// sessionType selects which model universe to show: 'copilot' → GitHub models,
// anything else → Claude models. Keeps Copilot models out of Claude sessions.
//
// serverUrl selects WHOSE list that is. Model lists are per server (017), so a
// session running on the work box must offer the work box's models — not the
// local one's. Omitted falls back to the primary server, which is right for the
// Claude family (it always runs on the primary).
//
// onProviderChange adds the PROVIDER submenu, with sessionType as the
// checked agent. Without onProviderChange the submenu is not rendered at all,
// so a caller that cannot support switching does not show a menu that lies.
//
// answeringModel is the model a `default` session's own events name: the
// checked Default says it, "Default, now Sonnet 5.5, 1M context".
//
// projectId, projectName and savedModel say when the project's saved model is
// no longer offered here (savedModelGoneSentence).
//
// lockedReason: the project runs on another Clarity server on this machine,
// which owns its settings (rc20) - the button stays reachable, disabled, and
// says why ("Running on production, port 3001: change it there.").
export const ModelSwitcher = ({
  currentModel,
  answeringModel = null,
  onModelChange,
  disabled,
  lockedReason = null,
  sessionType,
  serverUrl,
  onProviderChange,
  projectId = null,
  projectName = null,
  savedModel = null,
  isVisible = true,
  // IN A FORM (Add project): the same menu on a button that shows the chosen
  // model as text - one way to pick a model everywhere (Brett, 2026-12-22).
  inForm = false
}) => {
  const classes = useStyles()
  const currentWords = currentModel ? getModelShortName(currentModel, serverUrl, answeringModel) : null
  // This menu handles Escape itself (close a level, focus back on what opened
  // it) and CLAIMS it from the global shortcut — targeted to this control,
  // see utils/escapeOwnership.js.
  const escape = useEscapeOwner()
  // The catalog is fetched from the server at startup, so it can arrive AFTER
  // this has already rendered. Subscribing re-renders the picker when it lands
  // instead of leaving an empty list on screen for the session.
  useSyncExternalStore(subscribeToModelCatalog, getModelCatalogVersion, getModelCatalogVersion)
  // Same for agent availability — it lands on its own schedule, and until it
  // does every agent is offered.
  useSyncExternalStore(subscribeToAgents, getAgentsVersion, getAgentsVersion)
  const models = getModelsForSessionType(sessionType, serverUrl)
  // WHY THERE ARE NO MODELS (review H2): not installed, not signed in, did not
  // answer. Shown where the models would be, and said once when it is first known
  // - not on every open: on opening, focus lands on a choice, not on this.
  // Only by the session on screen (docs/TESTING-SPEECH.md: nothing from a session
  // that is not on screen); a hidden one says it when it is shown.
  const noModels = noModelsReason(sessionType, serverUrl)
  useEffect(() => {
    if (!noModels || !isVisible) return
    const key = `${serverUrl || ''}|${sessionType}|${noModels}`
    if (saidNoModels.has(key)) return
    saidNoModels.add(key)
    announceToLiveRegion(noModels)
  }, [noModels, serverUrl, sessionType, isVisible])

  // THE SAVED MODEL IS NO LONGER OFFERED (2026-12-01): the project starts on
  // Default and keeps it saved. Said once when the list that lacks it arrives
  // (page load, or 'models-changed'), politely; shown as the button's
  // description and at the top of the menu. Choosing a model clears it.
  const gone = savedModelGoneSentence(projectName || projectId, sessionType, savedModel, serverUrl)
  useEffect(() => {
    if (!gone) return
    const key = `${serverUrl || ''}|${projectId}|${savedModel}`
    if (saidGone.has(key)) return
    saidGone.add(key)
    announceToLiveRegion(gone)
  }, [gone, serverUrl, projectId, savedModel])

  // The `name` guard is not defensive noise. There are now TWO radio groups in
  // this tree ('model' here, 'provider' in the submenu), and if a provider
  // change ever reached this handler it would call onModelChange('codex') —
  // setting the model to a session type. Nothing would throw: the session would
  // just start on a model id that does not exist, and the toolbar would say so
  // out loud. Fluent gives the nested Menu its own context so this should not
  // fire today, but "should not" is doing a lot of work for a silent failure.
  const handleSelect = (event, data) => {
    if (data.name !== 'model') return
    const newModel = data.checkedItems?.[0]
    if (newModel && newModel !== currentModel) {
      onModelChange(newModel)
    }
  }

  // "Go and look now", rather than only picking up a changed list on a page
  // reload. The count is spoken because the whole point of refreshing is that
  // the list changed, and a silent menu gives no way to tell whether it did —
  // there is nothing visual to glance at here.
  const handleRefresh = async () => {
    announceToLiveRegion('refreshing model list', { assertive: true })
    await refreshModelCatalog(serverUrl)
    const count = getModelsForSessionType(sessionType, serverUrl).length
    const why = noModelsReason(sessionType, serverUrl)
    // Asked for, so said again whatever was said before.
    announceToLiveRegion(why ? `model list refreshed. ${why}` : `model list refreshed, ${count} model${count === 1 ? '' : 's'}`, { assertive: true })
  }

  const handleRefreshAgents = async () => {
    announceToLiveRegion('checking which agents are available', { assertive: true })
    // DESTRUCTURE — refreshAgents answers { ok, agents }, deliberately, so that a
    // re-probe that FAILED can still hand back the previous map rather than drop
    // it. Reading the envelope as if it were the map itself (which this did) makes
    // every lookup undefined and the envelope always truthy: the count was
    // therefore always 0 and the failure line was unreachable. Pressing "check
    // which agents are available" and always being told "0 ready" is worse than
    // not offering the button — it is a confident wrong answer to the exact
    // question asked.
    const { ok, agents } = await refreshAgents(serverUrl)
    // Counted from an EXPLICIT 'ready', not from "nothing to report". Those are
    // the same thing before a server has answered — which is what makes the
    // menu fail open — but after a re-probe they are not, and reporting an
    // agent we know nothing about as ready would overstate the very thing the
    // user just asked to have checked.
    const ready = agents
      ? SESSION_TYPES.filter(t => agents[t]?.state === 'ready').length
      : 0
    announceToLiveRegion(
      ok
        ? `agents checked, ${ready} ready`
        : 'could not check agents, offering all of them',
      { assertive: true }
    )
  }

  const handleProviderSelect = (event, data) => {
    if (data.name !== 'provider') return
    const next = data.checkedItems?.[0]
    if (next && next !== sessionType) {
      onProviderChange(next)
    }
  }

  // ONLY THE AGENTS THIS MACHINE HAS (Brett, 2026-11-21: nobody knows which
  // agent a machine has, so none is assumed). One that is not installed is not
  // listed; one that is installed but not signed in is listed with its remedy,
  // not selectable, because that is a few seconds' fix worth hearing about.
  //
  // The current agent is always listed and selectable even if the probe says
  // otherwise, so a machine that cannot run what a project is already set to
  // can still show that state rather than a radio group with nothing checked.
  const agentOptions = SESSION_TYPES
    .filter(type => type === sessionType || isAgentOfferable(type, serverUrl))
    .map(type => ({
      type,
      reason: type === sessionType ? null : agentNeedsAttention(type, serverUrl)
    }))

  // Every list becomes a shallow tree — GPT -> GPT-5.6 -> Sol — so the picker
  // navigates the same way whichever agent you are on. Levels that offer no
  // choice are dropped rather than grouped for the sake of it, so a short list
  // still comes out short. See utils/modelTree.js for the rules and why they
  // fail safe on an id nobody has seen.
  const modelTree = buildModelTree(models)

  // ONE renderer for the same tree in two places.
  //
  //   onPick absent — the CURRENT agent's own list. Leaves are radios in the
  //     'model' group, so the running model shows as checked. Each level is its
  //     own Fluent Menu and therefore its own radio-group context, so
  //     checkedValues is supplied per level rather than inherited from the root;
  //     otherwise the current model would show as checked only when it happened
  //     to live at the top.
  //
  //   onPick present — ANOTHER agent's list, inside the Change agent submenu.
  //     Leaves are plain items, because nothing there is "checked": you are not
  //     on that agent, and choosing one is a switch, not a selection. Picking one
  //     changes the agent AND the model in a single action.
  const renderModelNodes = (nodes, onPick) => nodes.map(node => {
    if (node.kind === 'model') {
      return onPick
        ? (
          <MenuItem key={node.key} onClick={() => onPick(node.model.id)}>
            {node.model.short_name}
          </MenuItem>
        )
        : (
          <MenuItemRadio key={node.key} name="model" value={node.model.id}>
            {node.model.id === currentModel ? currentWords : node.model.short_name}
          </MenuItemRadio>
        )
    }

    return (
      <Menu
        key={node.key}
        positioning={{ autoSize: 'height' }}
        {...(onPick ? {} : { checkedValues: { model: [currentModel] }, onCheckedValueChange: handleSelect })}
      >
        <MenuTrigger disableButtonEnhancement>
          {/* The branch holding the current model says which one it is. Grouping
              otherwise HIDES the checked item: in a flat list you meet it by
              arrowing past it, but in a tree it is behind a door with nothing on
              the outside to say so, and finding it would mean opening every
              branch in turn. Only meaningful for the current agent — another
              agent's list has nothing current in it. */}
          <MenuItem
            secondaryContent={
              !onPick && nodeContains(node, currentModel)
                ? currentWords
                : undefined
            }
          >
            {node.label}
          </MenuItem>
        </MenuTrigger>
        <MenuPopover {...escape.popoverProps}>
          <MenuList>{renderModelNodes(node.children, onPick)}</MenuList>
        </MenuPopover>
      </Menu>
    )
  })

  return (
    <div className={classes.container}>
      <Menu
        checkedValues={{ model: [currentModel] }}
        onCheckedValueChange={handleSelect}
        // SCROLL A LONG LIST (2026-09-08). A work machine enumerated far more
        // Copilot models than a personal one; the menu rendered at full height and
        // everything past the bottom of the window was simply unreachable.
        //
        // This is the whole fix — no CSS of ours. Fluent's own maxSize middleware
        // measures the space actually available in the viewport, caps the popover
        // to it, and sets overflow-y: auto itself once the content exceeds it. A
        // hardcoded pixel height would be a guess that is wrong on some screen, and
        // our own overflow rule on the MenuList would be dead code — the popover is
        // the element that gets the height, so it is the element that scrolls.
        //
        // Keyboard and screen-reader navigation are unchanged: arrowing moves focus
        // through every item in the same order, and the browser scrolls a newly
        // focused item into view, so nothing becomes unreachable by being off screen.
        positioning={{ autoSize: 'height' }}
        // Tracks open/closed so the model button claims Escape only while open.
        onOpenChange={escape.onOpenChange}
      >
        <MenuTrigger disableButtonEnhancement>
          {inForm
            ? (
              <Button
                icon={<Brain24Regular />}
                {...escape.triggerProps}
                aria-label={currentWords ? `Select model, current: ${currentWords}` : 'Select model'}
                disabled={disabled}
              >
                {currentWords || 'Select model'}
              </Button>
            )
            : (
              <ToolbarButton
                icon={<Brain24Regular />}
                {...escape.triggerProps}
                aria-label={currentWords ? `Select model, current: ${currentWords}` : 'Select model'}
                aria-description={lockedReason || gone || undefined}
                disabled={disabled}
                disabledFocusable={!disabled && !!lockedReason}
                title={lockedReason || gone || 'Select model'}
              />
            )}
        </MenuTrigger>
        <MenuPopover {...escape.popoverProps}>
          <MenuList>
            {noModels && <MenuGroupHeader>{noModels}</MenuGroupHeader>}
            {gone && <MenuGroupHeader>{gone}</MenuGroupHeader>}
            {renderModelNodes(modelTree.nodes)}

            {onProviderChange && (
              <>
                <MenuDivider />
                {/* A SUBMENU, and behind a divider, deliberately. Choosing a
                    model is reversible and cheap; choosing an agent ENDS THE
                    CONVERSATION, because a Copilot session cannot be resumed as
                    Grok. Those two must not sit adjacent in one flat list that
                    is navigated by ear — one arrow key too far should not be
                    able to destroy a session. */}
                <Menu
                  checkedValues={{ provider: [sessionType] }}
                  onCheckedValueChange={handleProviderSelect}
                  // Same treatment as the parent. This list is short today, but a
                  // submenu that silently stops being reachable as agents are added
                  // is exactly the failure we just had — and it costs nothing.
                  positioning={{ autoSize: 'height' }}
                >
                  <MenuTrigger disableButtonEnhancement>
                    {/* "Change agent", not "Agent: Codex". This opens a list of
                        what you can switch TO — labelling it with the current
                        value read as a status display and misled about what the
                        item does. Which agent is current is answered inside, by
                        the checked radio, which is where it belongs. */}
                    <MenuItem>Change agent</MenuItem>
                  </MenuTrigger>
                  <MenuPopover {...escape.popoverProps}>
                    <MenuList>
                      {agentOptions.map(({ type, reason }) => {
                        // The agent you are ALREADY on stays a plain radio: its
                        // models are the list one level up, so opening a submenu
                        // here would just show them a second time. The tick also
                        // stays where it is most useful — visible without opening
                        // anything, which is how you tell which agent you are on.
                        if (reason || type === sessionType) {
                          return (
                            <MenuItemRadio
                              key={type}
                              name="provider"
                              value={type}
                              // NOT selectable when this machine cannot run it, but
                              // still focusable — Fluent marks it aria-disabled and
                              // leaves it in the menu's arrow order, which is the
                              // ARIA menu convention and the whole point: you can
                              // find it and hear why, you just cannot pick it.
                              disabled={Boolean(reason)}
                              // The reason travels WITH the item. A tooltip alone is
                              // not read when arrowing through a menu, so the name
                              // carries it too rather than relying on hover.
                              title={reason || undefined}
                              secondaryContent={reason || undefined}
                            >
                              {getAgentDisplayName(type)}
                            </MenuItemRadio>
                          )
                        }

                        // AN AGENT YOU COULD SWITCH TO OPENS ONTO ITS OWN MODELS,
                        // so the whole change is one pass through the menu. It used
                        // to take two: switch agent, watch the session restart, then
                        // go back into the menu to pick the model you actually
                        // wanted — and the first thing the new agent did was start
                        // on a model you had not chosen.
                        const agentModels = buildModelTree(getModelsForSessionType(type, serverUrl))
                        return (
                          <Menu key={type} positioning={{ autoSize: 'height' }}>
                            <MenuTrigger disableButtonEnhancement>
                              <MenuItem>{getAgentDisplayName(type)}</MenuItem>
                            </MenuTrigger>
                            <MenuPopover {...escape.popoverProps}>
                              <MenuList>
                                {/* Switching WITHOUT choosing a model is still one
                                    action — this keeps whatever model that agent
                                    already remembers for this project. Without it
                                    the agent row would be a door only, and the
                                    simple switch would have become impossible. */}
                                <MenuItem onClick={() => onProviderChange(type)}>
                                  {getAgentDisplayName(type)}
                                </MenuItem>
                                <MenuDivider />
                                {/* An agent this server has, but with no models to
                                    offer: why, where its models would be. */}
                                {noModelsReason(type, serverUrl) && (
                                  <MenuItem disabled>{noModelsReason(type, serverUrl)}</MenuItem>
                                )}
                                {renderModelNodes(
                                  agentModels.nodes,
                                  modelId => onProviderChange(type, modelId)
                                )}
                              </MenuList>
                            </MenuPopover>
                          </Menu>
                        )
                      })}
                      <MenuDivider />
                      <MenuItem onClick={handleRefreshAgents}>Refresh agent list</MenuItem>
                    </MenuList>
                  </MenuPopover>
                </Menu>
              </>
            )}

            <MenuDivider />
            {/* Last, and after a divider, so arrowing through models never lands
                on it by accident — it is an action among a list of choices. */}
            <MenuItem onClick={handleRefresh}>Refresh model list</MenuItem>
          </MenuList>
        </MenuPopover>
      </Menu>
    </div>
  )
}

export default ModelSwitcher
