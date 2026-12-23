declare module 'semver' {
  const semver: {
    valid(version: string | null | undefined): string | null
    gt(v1: string, v2: string): boolean
    compare(v1: string, v2: string): -1 | 0 | 1
    rcompare(v1: string, v2: string): -1 | 0 | 1
    prerelease(version: string): readonly (string | number)[] | null
    satisfies(version: string, range: string, options?: { includePrerelease?: boolean }): boolean
    coerce(version: string): { version: string } | null
  }
  export default semver
}

declare module 'hosted-git-info' {
  interface HostedGitInfo {
    readonly type: string
    readonly domain: string
    readonly user: string
    readonly project: string
    readonly committish?: string
    readonly path?: string
    ssh(opts?: { noCommittish?: boolean }): string
    https(opts?: { noCommittish?: boolean; noGitPlus?: boolean }): string
  }
  const hostedGitInfo: {
    fromUrl(url: string, opts?: { noGitPlus?: boolean; noCommittish?: boolean }): HostedGitInfo | undefined
  }
  export default hostedGitInfo
}
