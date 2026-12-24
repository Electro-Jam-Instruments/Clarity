// clarity-server/lib/routes/pictures.js
//
// ONE PICTURE OF A CONVERSATION (#139), at the address its message gives. Read
// with a key like any other call (lib/auth.js); a session pass is refused.

import express from 'express';
import { readPicture } from '../pictures.js';

const router = express.Router();

router.get('/api/projects/:project_id/images/:image_id', (req, res) => {
  const picture = readPicture(req.params.project_id, req.params.image_id);
  if (!picture) return res.status(404).json({ success: false, error: 'not_found', message: 'That picture is not kept here' });
  res.set({
    'Content-Type': picture.mime,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'",
    // Its address is made from its bytes, so it never changes.
    'Cache-Control': 'private, max-age=31536000, immutable'
  });
  res.send(picture.bytes);
});

export default router;
