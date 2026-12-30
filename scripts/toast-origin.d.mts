/** Types for scripts/toast-origin.mjs, which vite.config.ts and test/toast-origin.test.ts import. */
export interface ToastOriginPlugin {
  name: string;
  enforce: 'pre';
  transform(code: string, id: string): { code: string; map: null } | undefined;
}

export declare function stampToast(code: string, id: string): string | undefined;
export declare function toastOrigin(): ToastOriginPlugin;
