// Item registry: definitions for items that can live in an entity's Inventory behaviour.
// Kept free of DOM code so behaviours, runtime actors, and the HUD share one source of truth.

export type ItemAction = 'dig';

export interface ItemDef {
  readonly id: ItemId;
  readonly name: string;
  readonly iconUrl: string;
  readonly action?: ItemAction;
}

export const ITEM_DEFS = {
  shovel: {
    id: 'shovel',
    name: 'Shovel',
    iconUrl: '/library/jueguin/items/shovel.png',
    action: 'dig',
  },
} as const satisfies Record<string, { id: string; name: string; iconUrl: string; action?: ItemAction }>;

export type ItemId = keyof typeof ITEM_DEFS;

export function isItemId(v: unknown): v is ItemId {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(ITEM_DEFS, v);
}

export function getItemDef(id: string | null | undefined): ItemDef | null {
  if (!id || !isItemId(id)) return null;
  return ITEM_DEFS[id];
}

export const ITEM_SLOT_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '', label: '(empty)' },
  ...Object.values(ITEM_DEFS).map((item) => ({ value: item.id, label: item.name })),
];
