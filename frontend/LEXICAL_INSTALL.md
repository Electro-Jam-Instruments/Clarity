# Lexical Package Installation Guide

This project uses a custom fork of Lexical from Electro-Jam-Instruments with accessibility enhancements and image support.

## Package Source

All @lexical/* packages are installed from GitHub releases:
https://github.com/Electro-Jam-Instruments/lexical/releases

## Clean Installation (Required when updating versions)

When updating to a new Lexical version, npm may serve cached .tgz files since the filenames don't change between releases (e.g., `lexical-markdown-0.38.2.tgz`).

**Always perform a full clean install when updating:**

```bash
cd frontend

# Remove node_modules and package-lock.json
rm -rf node_modules package-lock.json

# Clear npm cache to avoid serving stale tgz files
npm cache clean --force

# Fresh install
npm install
```

## Updating Package Versions

1. Edit `package.json` and update all `@lexical/*` package URLs to the new release tag:

   ```json
   "@lexical/markdown": "https://github.com/Electro-Jam-Instruments/lexical/releases/download/v0.38.2-a11y.5/lexical-markdown-0.38.2.tgz",
   ```

2. Update ALL Lexical packages to the same version - they must stay in sync.

3. Perform the clean installation steps above.

## Current Packages

The following packages are installed from the custom fork:

- `lexical` (core)
- `@lexical/accessibility` (screen reader announcements)
- `@lexical/clipboard`
- `@lexical/code`
- `@lexical/history`
- `@lexical/html`
- `@lexical/image` (image paste/drag-drop support)
- `@lexical/link`
- `@lexical/list`
- `@lexical/markdown`
- `@lexical/offset`
- `@lexical/react`
- `@lexical/rich-text`
- `@lexical/selection`
- `@lexical/table`
- `@lexical/text`
- `@lexical/utils`

## Troubleshooting

### "Failed to resolve entry for package" Error

If you see errors like:
```
Failed to resolve entry for package "@lexical/markdown".
The package may have incorrect main/module/exports specified in its package.json.
```

This typically means npm served a cached version. Fix with:
```bash
rm -rf node_modules package-lock.json
npm cache clean --force
npm install
```

### Vite Cache Issues

If the above doesn't work, also clear Vite's cache:
```bash
rm -rf node_modules/.vite
```

### Verify Installation

Check that packages are from the correct release:
```bash
npm ls @lexical/image
# Should show: @lexical/image@0.38.2
```

Check the package.json in node_modules to verify it has the expected exports:
```bash
cat node_modules/@lexical/markdown/package.json
```

## Custom Features in Fork

### @lexical/accessibility
- `AccessibilityPlugin` - Screen reader announcements for editor changes
- `$insertMarkdownAtSelection` - Insert markdown at cursor position

### @lexical/image
- `ImageNode` - Node type for images
- `ImagesPlugin` - Plugin to handle image rendering
- `DragDropPastePlugin` - Plugin for paste/drag-drop image insertion
- `$isImageNode` - Type guard for ImageNode
- `$createImageNode` - Factory function
