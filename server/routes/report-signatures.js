import { Router } from 'express';
import { asyncHandler } from '../helpers.js';
import { createSignature, readSignatureState, revokeSignature } from '../reportSignatures.js';

const router = Router();

router.get('/', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(readSignatureState(req.user, req.query));
}));

router.post('/', asyncHandler(async (req, res) => {
  res.status(201).json(createSignature(req));
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  res.json(revokeSignature(req));
}));

export default router;
