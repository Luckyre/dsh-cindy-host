// DSH 0.2.3-alpha.4 moved the pure event helpers to dsh-session's
// root and the full surface fold to dsh-session-store. Older hosts still
// provide all three from one public subpath. Resolve first so an evaluation
// error inside a legacy module is never mistaken for a missing export path.
let legacyUrl;
try {
  legacyUrl = import.meta.resolve('@deepseek-ai/dsh-session/surface');
} catch (error) {
  if (error?.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error;
}

const [events, store] = legacyUrl
  ? await import(legacyUrl).then(surface => [surface, surface])
  : await Promise.all([
    import('@deepseek-ai/dsh-session'),
    import('@deepseek-ai/dsh-session-store'),
  ]);

export const { deriveEventMessage, isAppendSurfaceEvent } = events;
export const { foldSurface } = store;

for (const [name, value] of Object.entries({ deriveEventMessage, isAppendSurfaceEvent, foldSurface })) {
  if (typeof value !== 'function') throw new TypeError('DSH session surface is missing ' + name);
}
