// frontend/src/components/messages/pictures.jsx
//
// THE PICTURES OF A MESSAGE (#139). A message carries each picture's address on
// its own server; the bytes are fetched with this page's key (config/serverKeys.js
// adds it), which an <img> address alone cannot do.

import { useEffect, useId, useRef, useState } from 'react'
import {
  Button, Dialog, DialogSurface, DialogTitle, Image,
  Menu, MenuItem, MenuList, MenuPopover, makeStyles, tokens
} from '@fluentui/react-components'
import { ESCAPE_OWNER } from '../../utils/escapeOwnership.js'
import { useMenuFocusOnOpen } from '../../hooks/useMenuFocusOnOpen.js'

const useStyles = makeStyles({
  row: { display: 'flex', flexWrap: 'wrap', gap: tokens.spacingHorizontalS, marginTop: tokens.spacingVerticalXS },
  small: { maxWidth: '100%', maxHeight: '30vh' },
  button: { padding: tokens.spacingHorizontalXXS, maxWidth: '100%' },
  // The picture gets the height; its name and the buttons share one line under it.
  surface: { display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalS, width: 'fit-content', maxWidth: '98vw', maxHeight: '98vh', padding: tokens.spacingHorizontalM },
  large: { alignSelf: 'center', maxWidth: '100%', minHeight: 0, objectFit: 'contain' },
  line: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: tokens.spacingHorizontalS, flexShrink: 0 },
  title: { flexGrow: 1, overflowWrap: 'anywhere' }
})

/** What a picture is called: its alt text when given, else its file name. */
export const pictureName = (picture) => picture.alt || picture.name || 'picture'

const fileOf = (target) => { try { target = decodeURIComponent(target) } catch { /* a plain % in a name */ } return target.split(/[\\/]/).pop() }
/** A Markdown picture the page itself can load. A file on the agent's computer is not: the message's own pictures show it. */
export const isWebPicture = (target) => /^(https?:|data:|\/\/)/i.test(target)
/** Is this Markdown picture one of the message's own, shown under its text? */
export const isShownPicture = (target, names) => !isWebPicture(target) && names.includes(fileOf(target))
/** The text to speak, without the Markdown pictures that are named after it as the message's own. */
export const withoutShownPictures = (text, pictures) => (pictures.length
  ? String(text ?? '').replace(/!\[[^\]\n]*\]\((?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"\n]*")?\)/g,
    (whole, angled, plain) => (isShownPicture(angled || plain, pictures.map(p => p.name)) ? '' : whole))
  : text)

/** The pictures of a message that can be shown. */
export const picturesOf = (message) => (message?.images || []).filter(p => p.url)

/** An address in this page for the picture's bytes; null until they are here. failed: they could not be had. */
function usePicture(serverUrl, picture) {
  const [state, setState] = useState({ src: null, failed: false })
  const url = `${serverUrl}${picture.url}`
  useEffect(() => {
    const stop = new AbortController()
    let src = null
    setState({ src: null, failed: false })
    fetch(url, { signal: stop.signal })
      .then(res => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.blob() })
      .then(blob => {
        if (stop.signal.aborted) return
        src = URL.createObjectURL(blob)
        setState({ src, failed: false })
      })
      .catch(() => { if (!stop.signal.aborted) setState({ src: null, failed: true }) })
    return () => { stop.abort(); if (src) URL.revokeObjectURL(src) }
  }, [url])
  return state
}

function savePicture(src, picture) {
  const link = document.createElement('a')
  link.href = src
  link.download = picture.name || `picture.${picture.mime.split('/')[1]}`
  link.click()
}

function Picture({ serverUrl, picture, className, onClick }) {
  const { src, failed } = usePicture(serverUrl, picture)
  if (failed) return <span>{`${pictureName(picture)}: not available`}</span>
  return src ? <Image className={className} src={src} alt={pictureName(picture)} onClick={onClick} /> : null
}

/**
 * A picture inside an opened message: a Tab stop. Enter or a click opens it
 * large; right-click, Shift+F10 or the Menu key opens its own menu. Its keys and
 * clicks stay here: the message list has its own meaning for them.
 */
function PictureButton({ serverUrl, picture, onShow }) {
  const styles = useStyles()
  const { src, failed } = usePicture(serverUrl, picture)
  const buttonRef = useRef(null)
  const hintId = useId()
  const [menuAt, setMenuAt] = useState(null)   // a new object for each opening
  const listRef = useMenuFocusOnOpen(!!menuAt, menuAt)
  const stay = (e) => e.stopPropagation()
  const show = () => onShow(picture, buttonRef.current)
  if (failed) return <span>{`${pictureName(picture)}: not available`}</span>
  if (!src) return null
  return (
    <span onClick={stay} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setMenuAt({}) }}>
      <Button ref={buttonRef} appearance="subtle" className={styles.button} aria-describedby={hintId} onClick={show}>
        <Image className={styles.small} src={src} alt={pictureName(picture)} />
      </Button>
      <span id={hintId} hidden>has context menu</span>
      <span onKeyDown={stay}>
        <Menu inline open={!!menuAt} positioning={{ target: buttonRef.current, position: 'below', align: 'start' }}
          onOpenChange={(e, data) => {
            if (data.open) return
            setMenuAt(null)
            if (data.type !== 'menuItemClick') buttonRef.current?.focus()
          }}>
          <MenuPopover {...ESCAPE_OWNER}>
            <MenuList ref={listRef} aria-label={`${pictureName(picture)} menu`}>
              <MenuItem onClick={show}>Show image</MenuItem>
              <MenuItem onClick={() => { savePicture(src, picture); buttonRef.current?.focus() }}>Save picture</MenuItem>
            </MenuList>
          </MenuPopover>
        </Menu>
      </span>
    </span>
  )
}

/**
 * A message's pictures, small. onShow(picture, opener) opens one large.
 * tabStops: inside an opened message, where each is a button; in the list's
 * rows a mouse click opens one and the keyboard has the message menu.
 */
export function MessagePictures({ serverUrl, pictures, onShow, tabStops = false }) {
  const styles = useStyles()
  if (!pictures.length) return null
  return (
    <div className={styles.row}>
      {pictures.map((picture, i) => (tabStops
        ? <PictureButton key={`${i}-${picture.id}`} serverUrl={serverUrl} picture={picture} onShow={onShow} />
        : <Picture key={`${i}-${picture.id}`} serverUrl={serverUrl} picture={picture} className={styles.small}
            onClick={(e) => { e.stopPropagation(); onShow(picture) }} />
      ))}
    </div>
  )
}

/** One picture, large, to look at or save. Opens when the picture is here, with focus on it, so its alt text is read. */
export function PictureDialog({ serverUrl, picture, onClose }) {
  const styles = useStyles()
  const pictureRef = useRef(null)
  const closeRef = useRef(null)
  const { src, failed } = usePicture(serverUrl, picture)
  const ready = !!src || failed
  useEffect(() => { (pictureRef.current || closeRef.current)?.focus() }, [ready])
  if (!ready) return null
  return (
    <Dialog open onOpenChange={(e, data) => { if (!data.open) onClose() }}>
      <DialogSurface className={styles.surface} {...ESCAPE_OWNER}>
        {failed ? <span>This picture is not available.</span>
          : <Image ref={pictureRef} tabIndex={0} className={styles.large} src={src} alt={pictureName(picture)} />}
        <div className={styles.line}>
          <DialogTitle className={styles.title}>{picture.name || pictureName(picture)}</DialogTitle>
          <Button disabledFocusable={!src} onClick={() => savePicture(src, picture)}>Save picture</Button>
          <Button ref={closeRef} appearance="primary" onClick={onClose}>Close</Button>
        </div>
      </DialogSurface>
    </Dialog>
  )
}
