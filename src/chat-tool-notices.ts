// Copyright (c) Mehmet Bektas <mbektasgh@outlook.com>

/**
 * Drops the "Calling tool" lines the chat has moved past. A line stays only
 * while its call is the latest thing in a turn still running, so the user sees
 * that something is happening without the reply filling up with parameters.
 * Tool calls are recognized by the parameters they carry in contentDetail.
 */
export function withoutFinishedToolNotices<
  T extends { contentDetail?: unknown }
>(contents: ReadonlyArray<T>, turnInProgress: boolean): T[] {
  return contents.filter(
    (item, index) =>
      !item.contentDetail || (turnInProgress && index === contents.length - 1)
  );
}
