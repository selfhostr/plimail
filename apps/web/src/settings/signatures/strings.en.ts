import type { Shape } from '../../i18n/core.ts';
import type { sg as fr } from './strings.ts';

export const sg: Shape<typeof fr> = {
  templates: 'Reply templates',
  newTemplate: 'New template',
  editTemplate: 'Edit template',
  templatesEmpty: 'No templates yet.',
  templatePlaceholder: 'Thank you, Appointment…',
  templateContent: 'Template text',
  deleteTemplateTitle: (name: string) => `Delete the template “${name}”?`,
  deleteTemplateBody: "This can't be undone.",
  library: 'Signatures',
  listLabel: 'Signatures',
  newSignature: 'New signature',
  empty: 'No signatures.',
  emptyPreview: 'Empty signature',
  usedBy: (n: number) => `Used by ${n}`,
  unused: 'Unused',
  menu: (name: string) => `More actions: ${name}`,
  rename: 'Rename',
  edit: 'Edit',
  remove: 'Delete',

  name: 'Name',
  namePlaceholder: 'Work, Personal…',
  create: 'Create',
  createTitle: 'New signature',
  editTitle: 'Edit signature',
  renameTitle: 'Rename signature',
  contentLabel: 'Signature content',
  limit: "You've reached the limit of 100 signatures.",
  lossy:
    "This signature contains tables, pasted images or formatting the editor can't keep. If you save, they will be removed. To keep the signature as it is, only rename it.",

  deleteTitle: (name: string) => `Delete “${name}”?`,
  deleteBody: (users: string[]) =>
    users.length
      ? `It is used by ${users.join(', ')}. They will no longer have a signature. This can't be undone.`
      : "No account or identity uses it. This can't be undone.",
  deleteConfirm: 'Delete',

  assignments: 'Signature of each account',
  account: (name: string) => `${name} account`,
  none: 'None',
  likeAccount: "The account's",
  accountSignature: (name: string) => `Signature for ${name}`,
  aliasSignature: (email: string) => `Signature of ${email}`,
  identity: 'Other sending address',
  addSignature: 'Add the signature',
  addSignatureTo: (name: string) => `Add the signature of ${name}`,
  addSignatureLabel: (name: string) => `Add the signature, ${name}`,
  noAccounts: 'No accounts yet.',
  assignError: "Couldn't change the signature. Try again in a moment.",
  toggleError: "Couldn't change this setting. Try again in a moment.",

  bold: 'Bold',
  italic: 'Italic',
  link: 'Link',
  linkUrl: 'Link address',
  linkApply: 'Apply',
  linkRemove: 'Remove link',
  list: 'Bulleted list',
  formatting: 'Formatting',

  image: 'Insert an image',
  imageUploading: 'Uploading image…',
  imageHint: 'PNG, JPEG, GIF or WebP, 5 MB at most. You can also paste or drag an image.',
  imageType: 'Choose a PNG, JPEG, GIF or WebP image.',
  imageTooLarge: 'The image is too large. Choose a smaller one (1 MB at most once saved).',
  imageQuota:
    "You've reached the limit of 50 signature images. Remove some from your signatures before adding more.",
  imageRate: 'Too many images sent at once. Try again in a minute.',
  imageUnreadable: "This image couldn't be read.",
  imageError: "Couldn't upload the image. Try again in a moment.",
};
