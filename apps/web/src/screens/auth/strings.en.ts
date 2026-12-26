import type { Shape } from '../../i18n/core.ts';
import type { a as fr } from './strings.ts';

export const a: Shape<typeof fr> = {
  brand: 'Plimail',
  tagline: 'Your mail, your messages and your calendar',
  license: 'Open source, MIT license',
  username: 'Username',
  password: 'Password',
  newPassword: 'New password',
  confirmPassword: 'Confirm password',
  passwordHint: 'At least 8 characters.',
  showPassword: 'Show password',
  hidePassword: 'Hide password',
  backToLogin: 'Back to sign in',

  login: {
    title: 'Sign in',
    submit: 'Sign in',
    forgot: 'Forgot your password?',
    passkey: 'Passkey',
    phone: 'Phone',
    noAccount: 'No account yet?',
    register: 'Create an account',
    passwordOff: 'Password sign-in is turned off on this server.',
  },

  notice: {
    expired: 'Your session has expired. Sign in again to pick up where you left off.',
    expiredDraft:
      'Your session has expired. The text the server had not received is kept in this browser: sign in again to get it back. It is deleted after 7 days, or if someone else signs in here.',
    expiredLost:
      'Your session has expired. A text or a file the server had not received is lost: it could not be kept in this browser. Sign in again.',
    lockedOut: 'Too many wrong PIN codes: the session was closed. Sign in again.',
    lockedOutDraft:
      'Too many wrong PIN codes: the session was closed, and the text the server had not received was deleted. Sign in again.',
    pinForgotten: 'Sign in again, then choose a new PIN code.',
    reset:
      'Password changed. Sign in with the new one. Your passkeys, trusted browsers, apps and API tokens were signed out: add your passkeys again in Settings > Security.',
    restored:
      "A backup was restored, and it has no administrator with your account's name. Sign in again with an account from the backup.",
    signedOut: 'You are signed out.',
    sso: 'Single sign-on is not available on this server.',
  },

  signOutWaiting: {
    title: 'Sign-out not finished',
    body: 'The server did not answer: your session is still open there. It will be closed as soon as the network is back. Keep this page open until then, above all if this is not your computer.',
  },

  leave: {
    title: 'A message is not saved',
    body: 'The server has not received it yet. If you sign out now, it is lost.',
    go: 'Sign out anyway',
  },

  second: {
    title: 'Two-step verification',
    totpHint: 'Enter the 6-digit code shown by your authenticator app.',
    emailHint: (hint: string) => `A 6-digit code was just sent to ${hint}.`,
    code: 'Code',
    remember: 'Remember this device',
    submit: 'Verify',
    resend: 'Resend the code',
    resent: (hint: string) => `New code sent to ${hint}.`,
    back: 'Use another account',
    enrollTitle: 'Turn on two-step verification',
    enrollHint:
      'This server requires it. Scan this code with your authenticator app, then enter the code it shows.',
    qr: 'QR code to scan with the authenticator app',
    secret: 'Or enter this key by hand',
    enrollSubmit: 'Turn on and sign in',
    enrollLoading: 'Preparing the code…',
    codesTitle: 'Your backup codes',
    codesHint:
      'Keep them somewhere safe: they will not be shown again. Each code works once, in place of the app code.',
    codesDone: 'I have saved my codes',
  },

  register: {
    title: 'Create an account',
    hint: 'Choose your username and your password.',
    inviteFor: (email: string) => `Invitation for ${email}.`,
    setupHint: 'This server has no administrator yet: this first account will be it.',
    setupCode: 'Setup code',
    setupWhere:
      'It is written in the server log. With Docker: “docker compose logs plimail”, the last line with “Setup code”.',
    setupNeeded: 'Enter the setup code.',
    setupWrong: 'This code is not right. If the server has restarted, take the last one written in the log.',
    submit: 'Create the account',
    closedTitle: 'Registration closed',
    closedHint: 'This server accepts new accounts by invitation. Ask your administrator for a link.',
    badInvite: 'This invitation link has expired or was already used. Ask your administrator for a new one.',
    haveAccount: 'Already have an account?',
  },

  forgot: {
    title: 'Forgot your password',
    hint: 'Enter the recovery address of your account. You will get a link there to choose a new password.',
    email: 'Recovery address',
    submit: 'Send the link',
    sent: 'If an account uses this address, a link valid for one hour was just sent to it.',
    noEmail: 'No recovery address? Your administrator can change your password.',
  },

  reset: {
    title: 'New password',
    hint: 'Choose your account password. Your other sessions will be closed.',
    submit: 'Change the password',
    missing: 'This link is incomplete. Reopen the link you received by email, or ask for a new one.',
    askAgain: 'Ask for a new link',
  },

  lock: {
    title: 'Session locked',
    pin: 'PIN code',
    unlocking: 'Unlocking…',
    wrong: 'Wrong code.',
    triesLeft: (n: number) => `Wrong code. ${n} ${n === 1 ? 'try' : 'tries'} left, then the session closes.`,
    forgot: 'Forgot the code?',
    signOut: 'Sign out',
    noPin: 'No PIN code is set for this account: sign out, then sign in again.',
  },

  newPin: {
    title: 'New PIN code',
    hint: 'Choose the code that will unlock your session: 4 to 6 digits.',
    pin: 'New PIN code',
    confirm: 'Confirm the code',
    submit: 'Save the code',
    later: 'Later',
    format: 'The code must be 4 to 6 digits.',
    mismatch: 'The two codes do not match.',
    expired:
      'The time is up. Choose the code in Settings > Security and data, or sign in again to do it here.',
  },

  errors: {
    required: 'Fill in this field.',
    credentials: 'Wrong username or password.',
    tooMany: 'Too many attempts. Sign-in is blocked for a few minutes: try again later.',
    tooManyCodes: 'Too many attempts. Sign in again in a few minutes.',
    timedOut: 'The time is up. Sign in again.',
    code: 'Wrong code. Check that your device’s clock is correct, then try again.',
    emailCode: 'Wrong or expired code.',
    resendWait: 'Wait a few minutes before asking for a new code.',
    smtpOff: 'Sending mail is turned off on this server. Your administrator can change your password.',
    server: 'The server is not responding. Try again in a moment.',
    passwordShort: 'The password must be at least 8 characters.',
    passwordLong: 'The password is too long (72 bytes at most).',
    passwordMismatch: 'The two passwords do not match.',
    usernameTaken: 'This username is already taken.',
    usernameInvalid: 'This username is not valid (1 to 120 characters, no control characters).',
    registerClosed: 'Registration is by invitation.',
    email: 'This address is not valid.',
    resetLink: 'This link has expired or was already used.',
    passkeyCancelled: 'Passkey sign-in cancelled.',
    passkeyRefused: 'This passkey cannot be used to sign you in.',
    passkeyExpired: 'The request has expired. Try again.',
    passkeyUnavailable: 'Passkeys are not available at this server address.',
  },
};
