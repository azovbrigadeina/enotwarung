// tests/domain/catalog.test.ts
import { describe, expect, it } from 'vitest';
import { CatalogService } from '@/domain/catalog/catalog-service';
import { SessionPayload } from '@/domain/auth/crypto';
import { InMemoryRepository } from '../helpers/in-memory-repo';

const ownerActor: SessionPayload = { userId: 'u-owner', name: 'Owner', role: 'owner' };
const cashierActor: SessionPayload = { userId: 'u-cashier', name: 'Kasir', role: 'cashier' };

describe('catalog-service', () => {
  it('allows owner to create category and visual menu items and forbids cashier', async () => {
    const repo = new InMemoryRepository();
    const catalog = new CatalogService(repo);
    const sotoCat = await catalog.createCategory(ownerActor, { name: 'Soto & Makanan', sortOrder: 1 });
    const item = await catalog.createMenuItem(ownerActor, {
      categoryId: sotoCat.id,
      name: 'Soto Ayam Kampung',
      imageUrl: '/images/menu/soto-ayam.jpg',
      salePrice: 15000,
    });

    expect(item.name).toBe('Soto Ayam Kampung');
    expect(item.imageUrl).toBe('/images/menu/soto-ayam.jpg');
    expect(item.salePrice).toBe(15000);

    await expect(
      catalog.createMenuItem(cashierActor, {
        categoryId: sotoCat.id,
        name: 'Es Jeruk',
        salePrice: 5000,
      })
    ).rejects.toThrow('Hanya Owner yang dapat mengelola menu.');
  });

  it('writes an AuditLog when menu price is updated and hides inactive items from POS', async () => {
    const repo = new InMemoryRepository();
    const catalog = new CatalogService(repo);
    const cat = await catalog.createCategory(ownerActor, { name: 'Minuman' });
    const esTeh = await catalog.createMenuItem(ownerActor, {
      categoryId: cat.id,
      name: 'Es Teh Manis',
      imageUrl: '/images/menu/es-teh.jpg',
      salePrice: 4000,
    });

    await catalog.updateMenuItem(ownerActor, esTeh.id, { salePrice: 5000 });
    const logs = repo.auditLogs;
    expect(logs).toHaveLength(1);
    expect(logs[0].action).toBe('UPDATE_MENU_PRICE');
    expect(logs[0].beforeData).toContain('4000');
    expect(logs[0].afterData).toContain('5000');

    await catalog.updateMenuItem(ownerActor, esTeh.id, { isActive: false });
    expect(await catalog.listActiveMenuForPos()).toHaveLength(0);
  });
});
