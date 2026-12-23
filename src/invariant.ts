/** Package-owned invariant companion for `@aikitllc/dsh-plugin-rul-sqlite`. */

const PACKAGE_NAME = '@aikitllc/dsh-plugin-rul-sqlite'

export const name = 'tool-rul-sqlite-invariant'
export const inject = ['invariants'] as const

export interface DshInvariantsContext {
  invariants: {
    register(pkg: string, installer: () => void): () => void
  }
}

/** Read-only codegraph plugin emits no custom session events; registers clean ownership. */
export const apply = (ctx: DshInvariantsContext): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, () => {}))
