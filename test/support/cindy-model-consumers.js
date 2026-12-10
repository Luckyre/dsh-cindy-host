import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Load actual consumer sources. Only unused React/application infrastructure is
 * stubbed; desktop wire validation and shared model policy execute unmodified. */
export async function loadCindyModelConsumers(checkout) {
  const root = pathToFileURL(resolve(checkout) + '/').href;
  const shared = root + 'packages/model-providers/src/';
  const desktopRoot = root + 'apps/desktop/src/';
  const desktop = desktopRoot + 'renderer/hooks/useDeviceProviders.ts';
  const desktopDefaults = desktopRoot + 'shared/newMakerDefaultTuple.ts';
  const mobile = root + 'apps/mobile/src/device-link/deviceProvidersCache.ts';
  const makerShared = root + 'packages/maker-shared/src/';
  const metadata = root + 'packages/device-link/src/metadataContinuity.ts';
  const never = '(){throw Error("UI infrastructure must not run in decoder contract tests")}';
  const stubs = {
    'react': 'export function useEffect' + never + ';export function useState' + never,
    '@/contexts/dataOwnerGeneration': 'export function getDataOwnerGeneration' + never + ';export function isDataOwnerGenerationCurrent' + never,
    '@/lib/logger': 'export function createLogger(){return {}}',
    '@/utils/ipcError': 'export function extractIpcError' + never,
  };
  const moduleOf = (source) => 'data:text/javascript,' + encodeURIComponent(source);
  const modelExports = ['effortResolution', 'registry', 'classification', 'provider-identity'];
  const hooks = registerHooks({ resolve(specifier, context, next) {
    const parent = context.parentURL;
    if (parent === desktop || parent === desktopDefaults || parent === mobile) {
      if (specifier === '@cindy/model-providers') {
        return next(moduleOf(modelExports.map(name => `export * from ${JSON.stringify(shared + name + '.ts')}`).join(';')), context);
      }
      if (specifier === '@cindy/model-providers/registry') return next(shared + 'registry.ts', context);
      if (specifier === '@cindy/maker-shared/device-link-contract') return next(makerShared + 'deviceLinkContract.ts', context);
      if (specifier === '@cindy/device-link') {
        const exports = existsSync(new URL(metadata)) ? `;export * from ${JSON.stringify(metadata)}` : '';
        return next(moduleOf('export const CONTROLLER_CAPABILITY_PROVIDER_LOGO_KINDS_V2="unused-in-parser"' + exports), context);
      }
      if (stubs[specifier]) return next(moduleOf(stubs[specifier]), context);
    }
    if (parent?.startsWith(desktopRoot) && specifier.startsWith('@/')) {
      const ts = new URL(desktopRoot + 'renderer/' + specifier.slice(2) + '.ts');
      if (existsSync(ts)) return next(ts.href, context);
    }
    if ([shared, desktopRoot, makerShared].some(prefix => parent?.startsWith(prefix)) && specifier.startsWith('.')) {
      const ts = new URL(specifier.replace(/\.js$/, '') + '.ts', parent);
      if (existsSync(ts)) return next(ts.href, context);
    }
    return next(specifier, context);
  }, load(url, context, next) {
    // Cindy's bundler resolves package-local JSON imports without attributes.
    if (url.startsWith(root + 'packages/model-providers/catalog/') && url.endsWith('.json')) {
      return next(url, { ...context, importAttributes: { type: 'json' } });
    }
    return next(url, context);
  } });
  try {
    const desktopApi = await import(desktop);
    const mobileApi = await import(mobile);
    return {
      parseDesktopProviders: desktopApi.parseDeviceProvidersPayload,
      ...(await import(desktopDefaults)),
      fetchMobileProviders: mobileApi.fetchDeviceProviders,
      evictMobileProviders: mobileApi.evictDeviceProviders,
      ...(await import(shared + 'unifiedSelection.ts')),
      ...(await import(shared + 'registry.ts')),
      ...(await import(shared + 'sections.ts')),
      dispose: () => hooks.deregister(),
    };
  } catch (error) { hooks.deregister(); throw error; }
}
