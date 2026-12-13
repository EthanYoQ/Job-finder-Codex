/** 翻页在官网声明的总数处停止。配置里的页数只是旧的估计值，不能让岗位变多的来源整家失败；
 * 这里只保留防止死循环的安全上限。 */
export const PAGE_SAFETY_LIMIT = 200;

export function pageSafetyLimit(configured?: number): number {
  return Math.max(PAGE_SAFETY_LIMIT, configured ?? 0);
}
