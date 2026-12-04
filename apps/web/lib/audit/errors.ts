/** An error whose message is safe and useful to show the person in chat. */
export class UserFacingError extends Error {
  constructor(message: string, public code: 'not_found' | 'forbidden' | 'invalid' | 'conflict' = 'invalid') { super(message); }
}
