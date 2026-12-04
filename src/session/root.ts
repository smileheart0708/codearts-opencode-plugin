type Parented<ID extends string> = { readonly parentID?: ID }

/**
 * 沿 parentID 向上找顶层会话；fork 不跟随，fork 出来的会话是新根。
 * 父会话查询失败时退回到当前会话，宁可多占一个槽，也不把子代理的请求算到别人头上。
 */
export function createRootResolver<ID extends string>(
  lookup: (sessionID: ID) => Promise<Parented<ID> | undefined>,
) {
  const roots = new Map<ID, ID>()

  const resolve = async (sessionID: ID): Promise<ID> => {
    const cached = roots.get(sessionID)
    if (cached !== undefined) return cached

    const chain: ID[] = []
    const seen = new Set<ID>()
    let current = sessionID
    for (;;) {
      const known = roots.get(current)
      if (known !== undefined) {
        current = known
        break
      }
      if (seen.has(current)) break
      seen.add(current)
      chain.push(current)

      let parent: ID | undefined
      try {
        parent = (await lookup(current))?.parentID
      } catch {
        // 查询失败不能当作“没有父会话”写缓存，否则一次瞬时错误会把整棵子树永久钉到错误的根，
        // 导致后续请求用错槽位。退回到当前会话（宁可多占一个槽），但不缓存，下次仍重新向上解析。
        return current
      }
      if (parent === undefined) break
      current = parent
    }

    for (const id of chain) roots.set(id, current)
    return current
  }

  return {
    resolve,
    forget: (sessionID: ID) => {
      roots.delete(sessionID)
    },
  }
}