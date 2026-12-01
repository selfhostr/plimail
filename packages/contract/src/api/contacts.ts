import { z } from 'zod';
import { BinaryBody, ErrorBody, NoBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/contacts.md';

export const ContactEmail = z.object({
  value: z.string(),
  type: z.string().optional(),
  primary: z.boolean().optional(),
});

export const ContactPhone = z.object({ value: z.string(), type: z.string().optional() });

/** A contact row as the create, update and list routes return it (snake_case, raw columns). */
export const Contact = z.object({
  id: z.string(),
  uid: z.string(),
  display_name: z.string().nullable(),
  first_name: z.string().nullable(),
  last_name: z.string().nullable(),
  primary_email: z.string().nullable(),
  emails: z.array(ContactEmail),
  phones: z.array(ContactPhone),
  organization: z.string().nullable(),
  notes: z.string().nullable(),
  is_auto: z.boolean(),
  send_count: z.number().int(),
  last_sent: z.string().nullable(),
  etag: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

/** List rows add a flag instead of the photo itself. */
export const ContactListItem = Contact.extend({ has_contact_photo: z.boolean() });

/** The detail route adds the photo data URI and the vCard text. */
export const ContactDetail = Contact.extend({
  photo_data: z.string().nullable(),
  vcard: z.string().nullable(),
});

export const ContactInput = z.object({
  displayName: z.string().nullish(),
  firstName: z.string().nullish(),
  lastName: z.string().nullish(),
  emails: z.array(ContactEmail).optional(),
  phones: z.array(ContactPhone).optional(),
  organization: z.string().nullish(),
  notes: z.string().nullish(),
});

const IdParams = z.object({ id: z.string() });

export const contactsRoutes = defineRoutes([
  {
    id: 'contacts.list',
    method: 'GET',
    path: '/api/contacts',
    auth: 'session',
    query: z.object({
      q: z.string().optional(),
      limit: z.string().optional(),
      offset: z.string().optional(),
      is_auto: z.string().optional(),
    }),
    responses: {
      200: z.object({ contacts: z.array(ContactListItem), total: z.number().int() }),
      401: ErrorBody,
      500: ErrorBody,
    },
    spec: `${SPEC}#contactslist`,
  },
  {
    id: 'contacts.photo',
    method: 'GET',
    path: '/api/contacts/photo',
    auth: 'session',
    query: z.object({ email: z.string() }),
    // Image bytes on 200, empty body on 400, 404, 500.
    responses: { 200: BinaryBody, 400: NoBody, 401: ErrorBody, 404: NoBody, 500: NoBody },
    spec: `${SPEC}#contactsphoto`,
  },
  {
    id: 'contacts.gravatar',
    method: 'GET',
    path: '/api/contacts/gravatar',
    auth: 'session',
    query: z.object({ email: z.string() }),
    // Image bytes on 200, empty body on 400, 404, 502.
    responses: { 200: z.instanceof(Uint8Array), 401: ErrorBody },
    spec: `${SPEC}#contactsgravatar`,
  },
  {
    id: 'contacts.get',
    method: 'GET',
    path: '/api/contacts/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: ContactDetail, 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#contactsget`,
  },
  {
    id: 'contacts.create',
    method: 'POST',
    path: '/api/contacts',
    auth: 'session',
    body: ContactInput,
    responses: { 201: Contact, 400: ErrorBody, 401: ErrorBody, 409: ErrorBody },
    spec: `${SPEC}#contactscreate`,
  },
  {
    id: 'contacts.update',
    method: 'PATCH',
    path: '/api/contacts/:id',
    auth: 'session',
    params: IdParams,
    body: ContactInput,
    responses: { 200: Contact, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody, 409: ErrorBody },
    spec: `${SPEC}#contactsupdate`,
  },
  {
    id: 'contacts.delete',
    method: 'DELETE',
    path: '/api/contacts/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: z.object({ ok: z.literal(true) }), 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#contactsdelete`,
  },
]);
