/*--------------------------------------------------------------
 *  Copyright (c) Nicky<giscafer@outlook.com>. All rights reserved.
 *  Github: https://github.com/giscafer
 *-------------------------------------------------------------*/

import { DataTransfer, DataTransferItem, TreeDragAndDropController } from 'vscode';
import { LeekTreeItem } from '../shared/leekTreeItem';
import { SortType } from '../shared/typed';
import { LeekFundConfig } from '../shared/leekConfig';
import { StockProvider } from './stockProvider';

// 自选股拖拽排序用的 MIME type（约定与 view id 关联）
const STOCK_MIME = 'application/vnd.code.tree.leekFundView.stock';

// 同市场前缀校验（与 leekConfig.ts 的 setStockUpCfg / setStockDownCfg 保持一致）
const MARKET_REGEX = [
  /^(sh|sz|bj)/,
  /^(hk)/,
  /^(usr_)/,
  /^(nf_)/,
  /^(hf_)/,
];

/**
 * 判断两只股票是否属于同一市场（决定能否拖拽互换位置）
 */
function isSameMarket(a: string, b: string): boolean {
  return MARKET_REGEX.some((re) => re.test(a) && re.test(b));
}

/**
 * 自选股拖拽排序控制器
 *
 * 行为约定：
 * - 仅允许同市场内排序（A↔A / 港↔港 / 美↔美 / 期↔期），跨市场直接忽略，与右键「上移/下移」语义一致；
 * - 分类节点（A Stock / HK Stock / ...）不可被拖动，也不可作为 drop 目标；
 * - drop 时强制把 stockSort 切回 NORMAL，确保自定义顺序能立即生效（否则 ASC/DESC 会覆盖）；
 * - 顺序同步链：provider.setOrder(NORMAL) → setConfig('leek-fund.stockSort', NORMAL) → setConfig('leek-fund.stocks', newArr)，
 *   最后一步会触发 onDidChangeConfiguration 自动 refresh，无需手动刷新。
 */
export class StockDragAndDropController implements TreeDragAndDropController<LeekTreeItem> {
  readonly dragMimeTypes: string[] = [STOCK_MIME];
  readonly dropMimeTypes: string[] = [STOCK_MIME];

  constructor(private provider: StockProvider) {}

  handleDrag(source: LeekTreeItem[], dataTransfer: DataTransfer): void | Thenable<void> {
    // 过滤掉分类节点，只收集叶子股票节点的 code（即 item.id）
    const codes = source
      .filter((item) => !item.isCategory)
      .map((item) => item.id as string)
      .filter((code): code is string => !!code);

    if (codes.length === 0) {
      return;
    }

    dataTransfer.set(STOCK_MIME, new DataTransferItem(JSON.stringify(codes)));
  }

  async handleDrop(
    target: LeekTreeItem | undefined,
    dataTransfer: DataTransfer
  ): Promise<void> {
    // drop 到空白或分类节点上：忽略
    if (!target || target.isCategory) {
      return;
    }

    const item = dataTransfer.get(STOCK_MIME);
    if (!item) {
      return;
    }

    let sourceCodes: string[];
    try {
      sourceCodes = JSON.parse(item.value);
    } catch {
      return;
    }
    if (!Array.isArray(sourceCodes) || sourceCodes.length === 0) {
      return;
    }

    const targetCode = target.id as string;
    if (!targetCode) {
      return;
    }

    // 仅允许同市场内排序：任一 source 与 target 不同市场，整体忽略
    const allSameMarket = sourceCodes.every((code) => isSameMarket(code, targetCode));
    if (!allSameMarket) {
      return;
    }

    // 读取当前配置数组（兼容历史可能的二维格式）
    const raw = LeekFundConfig.getConfig('leek-fund.stocks') || [];
    const arr: string[] = Array.isArray(raw) ? raw.flat() : [];

    const targetIndex = arr.indexOf(targetCode);
    if (targetIndex === -1) {
      // target 不在配置里（数据不一致），放弃
      return;
    }

    // 在原配置中保持 source 的相对顺序，统一移除后准备插入
    const orderedSources = sourceCodes.filter((c) => arr.includes(c));
    if (orderedSources.length === 0) {
      return;
    }
    const remaining = arr.filter((c) => !orderedSources.includes(c));

    // 由于 remaining 已经移除了 source，target 在 remaining 中的索引可能前移
    let insertAt = remaining.indexOf(targetCode);
    if (insertAt === -1) {
      // target 恰好是 source 之一已被移除，回退到原位置（夹紧）
      insertAt = Math.min(targetIndex, remaining.length);
    }

    // 插入到 target 之前（即拖到某项上时，source 排在该项前面，符合「放在这里」直觉）
    const newArr = [
      ...remaining.slice(0, insertAt),
      ...orderedSources,
      ...remaining.slice(insertAt),
    ];

    if (newArr.join(',') === arr.join(',')) {
      return; // 顺序未变化
    }

    // 顺序关键：先同步 provider 实例字段，避免 refresh 时用旧 order 排序
    this.provider.setOrder(SortType.NORMAL);
    await LeekFundConfig.setConfig('leek-fund.stockSort', SortType.NORMAL);
    await LeekFundConfig.setConfig('leek-fund.stocks', newArr);
  }
}
