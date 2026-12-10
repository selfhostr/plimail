import { z } from 'zod';
import { ErrorBody, OkBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/contact-groups.md';

/** `local` groups are made here; `category` ones mirror the CATEGORIES of cards a CardDAV client pushed. */
export const ContactGroupSource = z.enum(['local', 'category']);

export const ContactGroup = z.object({
  id: z.string(),
  name: z.string(),
  source: ContactGroupSource,
  member_count: z.number().int(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const ContactGroupMember = z.object({
  id: z.string(),
  display_name: z.string().nullable(),
  primary_email: z.string().nullable(),
  has_contact_photo: z.boolean(),
});

export const ContactGroupDetail = z.object({
  id: z.string(),
  name: z.string(),
  source: ContactGroupSource,
  members: z.array(ContactGroupMember),
});

/** A group for the composer's recipient autocomplete: only the members that have an address. */
export const ContactGroupSuggestion = z.object({
  id: z.string(),
  name: z.string(),
  members: z.array(z.object({ name: z.string().nullable(), email: z.string() })),
});

export const ContactGroupBody = z.object({ name: z.string() });

export const ContactGroupMembersBody = z.object({ contactIds: z.array(z.string()) });

const GroupParams = z.object({ id: z.string() });

export const contactGroupsRoutes = defineRoutes([
  {
    id: 'contactGroups.list',
    method: 'GET',
    path: '/api/contact-groups',
    auth: 'session',
    responses: { 200: z.object({ groups: z.array(ContactGroup) }), 401: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#contactgroupslist`,
  },
  {
    id: 'contactGroups.suggest',
    method: 'GET',
    path: '/api/contact-groups/suggest',
    auth: 'session',
    query: z.object({ q: z.string().optional() }),
    responses: {
      200: z.object({ groups: z.array(ContactGroupSuggestion) }),
      400: ErrorBody,
      401: ErrorBody,
      500: ErrorBody,
    },
    spec: `${SPEC}#contactgroupssuggest`,
  },
  {
    id: 'contactGroups.get',
    method: 'GET',
    path: '/api/contact-groups/:id',
    auth: 'session',
    params: GroupParams,
    responses: { 200: ContactGroupDetail, 401: ErrorBody, 404: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#contactgroupsget`,
  },
  {
    id: 'contactGroups.create',
    method: 'POST',
    path: '/api/contact-groups',
    auth: 'session',
    body: ContactGroupBody,
    responses: { 201: ContactGroup, 400: ErrorBody, 401: ErrorBody, 409: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#contactgroupscreate`,
  },
  {
    id: 'contactGroups.rename',
    method: 'PATCH',
    path: '/api/contact-groups/:id',
    auth: 'session',
    params: GroupParams,
    body: ContactGroupBody,
    responses: {
      200: ContactGroup,
      400: ErrorBody,
      401: ErrorBody,
      403: ErrorBody,
      404: ErrorBody,
      409: ErrorBody,
      500: ErrorBody,
    },
    spec: `${SPEC}#contactgroupsrename`,
  },
  {
    id: 'contactGroups.delete',
    method: 'DELETE',
    path: '/api/contact-groups/:id',
    auth: 'session',
    params: GroupParams,
    responses: { 200: OkBody, 401: ErrorBody, 403: ErrorBody, 404: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#contactgroupsdelete`,
  },
  {
    id: 'contactGroups.addMembers',
    method: 'POST',
    path: '/api/contact-groups/:id/members',
    auth: 'session',
    params: GroupParams,
    body: ContactGroupMembersBody,
    responses: {
      200: ContactGroupDetail,
      400: ErrorBody,
      401: ErrorBody,
      403: ErrorBody,
      404: ErrorBody,
      500: ErrorBody,
    },
    spec: `${SPEC}#contactgroupsaddmembers`,
  },
  {
    id: 'contactGroups.removeMember',
    method: 'DELETE',
    path: '/api/contact-groups/:id/members/:contactId',
    auth: 'session',
    params: z.object({ id: z.string(), contactId: z.string() }),
    responses: { 200: OkBody, 401: ErrorBody, 403: ErrorBody, 404: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#contactgroupsremovemember`,
  },
]);
