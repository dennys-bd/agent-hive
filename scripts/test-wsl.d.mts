/** Types for scripts/test-wsl.mjs, which test/test-wsl.test.ts imports at run time (#948). */
export declare const WSL_GLOB: string;
export declare const BARE_GLOB: string;

/** The lane's test files under `root`, a dist/-shaped folder: '/'-separated and sorted. isBare: the ones of a distro with no Node (#1314). */
export declare function wslFiles(root: string, isBare?: boolean): string[];
