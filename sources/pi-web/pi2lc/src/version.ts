declare const PI2LC_VERSION: string | undefined
// The build defines PI2LC_VERSION from package.json, while tests run the sources as is.
export const version: string =
  typeof PI2LC_VERSION === 'string' ? PI2LC_VERSION : '0.0.0-source'
