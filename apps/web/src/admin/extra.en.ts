import type { Shape } from '../i18n/core.ts';
import type { adx as fr } from './extra.ts';

export const adx: Shape<typeof fr> = {
  notConnected: 'Not connected',
  transcription: {
    title: 'Transcription model',
    hint: 'Voice notes in Chat are transcribed by an OpenAI-compatible speech-to-text service. Without one they still send and play, but have no text. By default the instance’s AI account is used when its provider speaks the OpenAI protocol.',
    baseUrl: 'Service address',
    baseUrlHint:
      'A public https address, for example https://api.openai.com/v1 or your own Whisper server. Empty: the server environment, then the instance’s AI account.',
    model: 'Model',
    modelHint: 'The transcription model asked of the service. Empty: the default model.',
    key: 'API key',
    keyHint: 'Sent to the transcription service only, never shown again.',
    viaOwn: 'The instance’s own service',
    viaEnvironment: 'Service from the server environment',
    viaInstance: 'The instance’s AI account',
    viaNone: 'No service: voice notes are not transcribed',
    ready: 'Active',
    notReady: 'Inactive',
    invalidUrl: 'The address must be an https URL on a public host.',
    failed: 'The setting could not be saved.',
    keyNone: 'No key stored',
  },
};
