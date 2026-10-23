// src/domain/catalog/catalog-service.ts
import crypto from 'crypto';
import { SessionPayload } from '@/domain/auth/crypto';
import { WarungRepository } from '@/server/repository-types';

export interface CategoryRecord {
  id: string;
  name: string;
  sortOrder: number;
  isActive: boolean;
}

export interface MenuItemRecord {
  id: string;
  categoryId: string;
  name: string;
  imageUrl: string | null;
  salePrice: number;
  sortOrder: number;
  isActive: boolean;
}

export interface AuditLogEntry {
  id: string;
  actorUserId: string;
  action: string;
  entityType: string;
  entityId: string;
  beforeData: string | null;
  afterData: string | null;
  createdAt: Date;
}

export class CatalogService {
  constructor(private readonly repo: WarungRepository) {}

  private assertOwner(actor: SessionPayload): void {
    if (actor.role !== 'owner') {
      throw new Error('Hanya Owner yang dapat mengelola menu.');
    }
  }

  async createCategory(
    actor: SessionPayload,
    input: { name: string; sortOrder?: number }
  ): Promise<CategoryRecord> {
    this.assertOwner(actor);
    const trimmed = input.name.trim();
    if (!trimmed) {
      throw new Error('Nama kategori wajib diisi.');
    }
    const record: CategoryRecord = {
      id: crypto.randomUUID(),
      name: trimmed,
      sortOrder: input.sortOrder ?? 0,
      isActive: true,
    };
    await this.repo.saveCategory(record);
    return record;
  }

  async createMenuItem(
    actor: SessionPayload,
    input: {
      categoryId: string;
      name: string;
      imageUrl?: string | null;
      salePrice: number;
      sortOrder?: number;
    }
  ): Promise<MenuItemRecord> {
    this.assertOwner(actor);
    const category = (await this.repo.listCategories()).find(
      (c) => c.id === input.categoryId
    );
    if (!category) {
      throw new Error('Kategori tidak ditemukan.');
    }
    if (!Number.isInteger(input.salePrice) || input.salePrice <= 0) {
      throw new Error('Harga jual wajib diisi.');
    }

    const record: MenuItemRecord = {
      id: crypto.randomUUID(),
      categoryId: input.categoryId,
      name: input.name.trim(),
      imageUrl: input.imageUrl ?? null,
      salePrice: input.salePrice,
      sortOrder: input.sortOrder ?? 0,
      isActive: true,
    };
    await this.repo.saveMenuItem(record);
    return record;
  }

  async updateMenuItem(
    actor: SessionPayload,
    id: string,
    patch: Partial<{
      name: string;
      categoryId: string;
      imageUrl: string | null;
      salePrice: number;
      isActive: boolean;
    }>
  ): Promise<MenuItemRecord> {
    this.assertOwner(actor);
    const item = await this.repo.findMenuItemById(id);
    if (!item) {
      throw new Error('Item menu tidak ditemukan.');
    }

    if (patch.salePrice !== undefined && patch.salePrice !== item.salePrice) {
      if (!Number.isInteger(patch.salePrice) || patch.salePrice <= 0) {
        throw new Error('Harga jual wajib diisi.');
      }
      await this.repo.saveAuditLog({
        id: crypto.randomUUID(),
        actorUserId: actor.userId,
        action: 'UPDATE_MENU_PRICE',
        entityType: 'MenuItem',
        entityId: item.id,
        beforeData: JSON.stringify({ name: item.name, salePrice: item.salePrice }),
        afterData: JSON.stringify({ name: patch.name ?? item.name, salePrice: patch.salePrice }),
        createdAt: new Date(),
      });
      item.salePrice = patch.salePrice;
    }

    if (patch.name !== undefined) item.name = patch.name.trim();
    if (patch.categoryId !== undefined) item.categoryId = patch.categoryId;
    if (patch.imageUrl !== undefined) item.imageUrl = patch.imageUrl;
    if (patch.isActive !== undefined) item.isActive = patch.isActive;

    await this.repo.saveMenuItem(item);
    return item;
  }

  async getMenuItemById(
    id: string
  ): Promise<{ item: MenuItemRecord; categoryName: string }> {
    const item = await this.repo.findMenuItemById(id);
    if (!item) {
      throw new Error('Item menu tidak ditemukan.');
    }
    const categories = await this.repo.listCategories();
    const category = categories.find((c) => c.id === item.categoryId);
    return {
      item,
      categoryName: category?.name ?? 'Umum',
    };
  }

  async updateCategory(
    actor: SessionPayload,
    id: string,
    patch: Partial<{ name: string; sortOrder: number; isActive: boolean }>
  ): Promise<CategoryRecord> {
    this.assertOwner(actor);
    const categories = await this.repo.listCategories();
    const cat = categories.find((c) => c.id === id);
    if (!cat) {
      throw new Error('Kategori tidak ditemukan.');
    }
    if (patch.name !== undefined) {
      const trimmed = patch.name.trim();
      if (!trimmed) throw new Error('Nama kategori wajib diisi.');
      cat.name = trimmed;
    }
    if (patch.sortOrder !== undefined) cat.sortOrder = patch.sortOrder;
    if (patch.isActive !== undefined) cat.isActive = patch.isActive;
    await this.repo.saveCategory(cat);
    return cat;
  }

  async listAllMenuItems(): Promise<Array<MenuItemRecord & { categoryName: string }>> {
    const [menuItems, categories] = await Promise.all([
      this.repo.listMenuItems(),
      this.repo.listCategories(),
    ]);
    return menuItems.map((m) => {
      const category = categories.find((c) => c.id === m.categoryId);
      return { ...m, categoryName: category?.name ?? 'Umum' };
    });
  }

  async listActiveMenuForPos(): Promise<Array<MenuItemRecord & { categoryName: string }>> {
    const all = await this.listAllMenuItems();
    return all.filter((m) => m.isActive);
  }

  async listCategories(): Promise<CategoryRecord[]> {
    return this.repo.listCategories();
  }
}
