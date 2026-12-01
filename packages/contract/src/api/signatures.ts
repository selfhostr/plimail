import { z } from 'zod';
import { defineRoutes, ErrorBody } from '../route.ts';

const SPEC = 'specs/api/signatures.md';

/** A signature library entry. `html` is sanitized and may be empty. */
export const Signature = z.object({
  id: z.uuid(),
  name: z.string().max(200),
  html: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const SignatureIdParams = z.object({ id: z.string() });

export const CreateSignatureBody = z.object({
  name: z.string(),
  html: z.string().nullish(),
});

/** At least one of the two keys, otherwise 400 `Nothing to update`. */
export const UpdateSignatureBody = z.object({
  name: z.string().optional(),
  html: z.string().nullish(),
});

export const AssignSignatureBody = z.object({
  accountId: z.uuid(),
  aliasId: z.uuid().nullish(),
  signatureId: z.uuid().nullish(),
});

/** `signature` is the sanitized copy now stored on the account or alias, null for none. */
export const SignatureAssignment = z.object({
  accountId: z.string(),
  aliasId: z.string().nullable(),
  signatureId: z.string().nullable(),
  signature: z.string().nullable(),
});

export const SignaturesOkBody = z.object({ ok: z.literal(true) });

export const SignatureImageParams = z.object({ id: z.string() });

/** What an upload returns. `url` is what the signature's `<img src>` names. */
export const SignatureImage = z.object({
  id: z.uuid(),
  url: z.string().regex(/^\/api\/signature-images\/[0-9a-f-]+$/i),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

/** 409 of an upload over the quota (50 images or 20 MiB). */
export const SignatureImageQuotaError = ErrorBody.extend({ code: z.literal('signature_image_quota') });

export const signaturesRoutes = defineRoutes([
  {
    id: 'signatures.list',
    method: 'GET',
    path: '/api/signatures',
    auth: 'session',
    responses: { 200: z.array(Signature), 401: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#signatureslist`,
  },
  {
    id: 'signatures.create',
    method: 'POST',
    path: '/api/signatures',
    auth: 'session',
    body: CreateSignatureBody,
    responses: { 201: Signature, 400: ErrorBody, 401: ErrorBody, 409: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#signaturescreate`,
  },
  {
    id: 'signatures.assign',
    method: 'PUT',
    path: '/api/signatures/assignment',
    auth: 'session',
    body: AssignSignatureBody,
    responses: { 200: SignatureAssignment, 401: ErrorBody, 404: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#signaturesassign`,
  },
  {
    id: 'signatures.update',
    method: 'PUT',
    path: '/api/signatures/:id',
    auth: 'session',
    params: SignatureIdParams,
    body: UpdateSignatureBody,
    responses: { 200: Signature, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#signaturesupdate`,
  },
  {
    id: 'signatures.delete',
    method: 'DELETE',
    path: '/api/signatures/:id',
    auth: 'session',
    params: SignatureIdParams,
    responses: { 200: SignaturesOkBody, 401: ErrorBody, 404: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#signaturesdelete`,
  },
  {
    id: 'signatureImages.upload',
    method: 'POST',
    path: '/api/signature-images',
    auth: 'session',
    // The body is the image file itself (`Content-Type: image/*`), not JSON.
    responses: {
      201: SignatureImage,
      400: ErrorBody,
      401: ErrorBody,
      409: SignatureImageQuotaError,
      413: ErrorBody,
      415: ErrorBody,
      429: ErrorBody,
    },
    spec: `${SPEC}#signatureimagesupload`,
  },
  {
    id: 'signatureImages.get',
    method: 'GET',
    path: '/api/signature-images/:id',
    auth: 'session',
    params: SignatureImageParams,
    // 200 is the image bytes (not JSON); 404 has an empty body.
    responses: { 200: z.instanceof(Uint8Array), 401: ErrorBody, 404: z.undefined() },
    spec: `${SPEC}#signatureimagesget`,
  },
]);
