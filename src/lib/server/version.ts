/** The program version of this build (tools/version.ts); 'dev' when run without the build step. */
export const VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev';
