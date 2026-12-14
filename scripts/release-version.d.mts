/** Types for scripts/release-version.mjs, which test/release-version.test.ts imports at run time (#1162). */
export interface ReleaseLookup {
  tagExists(tag: string): Promise<boolean>;
  releaseExists(tag: string): Promise<boolean>;
}

export interface VersionCheck {
  ok: boolean;
  error?: string;
  prerelease: boolean;
}

export declare function isSemver(version: string): boolean;
export declare function checkVersion(version: string, ref: string | undefined, lookup: ReleaseLookup): Promise<VersionCheck>;
