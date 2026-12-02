import { z } from 'zod';
import { ErrorBody, OkBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/categories.md';

export const CategorySourceType = z.enum(['manual', 'builtin', 'url']);

/** Longest `value` a source may have (the old backend had no cap). */
export const MAX_CATEGORY_SOURCE_VALUE = 2048;
/** `category_list_sources.label` is VARCHAR(200). */
export const MAX_CATEGORY_SOURCE_LABEL = 200;

const Timestamp = z.string();

/** The columns every answer about a source carries. */
const SourceBase = z.object({
  id: z.string(),
  source_type: z.string(),
  value: z.string(),
  label: z.string().nullable(),
  enabled: z.boolean(),
  last_fetched_at: Timestamp.nullable(),
  fetch_ok: z.boolean().nullable(),
  fetch_error: z.string().nullable(),
});

/** A source as `categories.addSource` answers it (no `domain_count`). */
export const CategorySourceAdded = SourceBase.extend({ created_at: Timestamp });

/** A source as the list answers it: `domain_count` is null when nothing was fetched or the list is empty. */
export const CategorySource = CategorySourceAdded.extend({ domain_count: z.int().min(0).nullable() });

/** A source as `categories.toggleSource` answers it (no `domain_count`, no `created_at`). */
export const CategorySourceToggled = SourceBase;

export const CategorySourceList = z.object({
  sources: z.array(CategorySource),
  /** Names of the engine's built-in sets (`BUILTIN_SOCIAL_SETS`). */
  builtinSets: z.array(z.string()),
});

/** Checked by the route, so that each problem gets the old message (specs/api/categories.md). */
export const AddCategorySourceBody = z.object({
  sourceType: z.unknown(),
  value: z.unknown(),
  label: z.unknown().optional(),
});

export const ToggleCategorySourceBody = z.object({ enabled: z.boolean() });

export const RefreshCategorySourceResult = z.object({
  ok: z.literal(true),
  domainCount: z.int().min(0),
  error: z.string().nullable(),
});

const SourceIdParams = z.object({ id: z.string() });

export const categoriesRoutes = defineRoutes([
  {
    id: 'categories.listSources',
    method: 'GET',
    path: '/api/categories/sources',
    auth: 'session',
    responses: { 200: CategorySourceList, 401: ErrorBody },
    spec: `${SPEC}#categorieslistsources`,
  },
  {
    id: 'categories.addSource',
    method: 'POST',
    path: '/api/categories/sources',
    auth: 'session',
    body: AddCategorySourceBody,
    responses: {
      201: z.object({ source: CategorySourceAdded }),
      400: ErrorBody,
      401: ErrorBody,
      409: ErrorBody,
      429: ErrorBody,
    },
    spec: `${SPEC}#categoriesaddsource`,
  },
  {
    id: 'categories.toggleSource',
    method: 'PATCH',
    path: '/api/categories/sources/:id',
    auth: 'session',
    params: SourceIdParams,
    body: ToggleCategorySourceBody,
    responses: {
      200: z.object({ source: CategorySourceToggled }),
      400: ErrorBody,
      401: ErrorBody,
      404: ErrorBody,
    },
    spec: `${SPEC}#categoriestogglesource`,
  },
  {
    id: 'categories.deleteSource',
    method: 'DELETE',
    path: '/api/categories/sources/:id',
    auth: 'session',
    params: SourceIdParams,
    responses: { 200: OkBody, 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#categoriesdeletesource`,
  },
  {
    id: 'categories.refreshSource',
    method: 'POST',
    path: '/api/categories/sources/:id/refresh',
    auth: 'session',
    params: SourceIdParams,
    responses: {
      200: RefreshCategorySourceResult,
      400: ErrorBody,
      401: ErrorBody,
      404: ErrorBody,
      429: ErrorBody,
    },
    spec: `${SPEC}#categoriesrefreshsource`,
  },
  {
    id: 'categories.recategorize',
    method: 'POST',
    path: '/api/categories/recategorize/:accountId',
    auth: 'session',
    params: z.object({ accountId: z.string() }),
    responses: { 202: OkBody, 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#categoriesrecategorize`,
  },
]);
