import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@acropora/database";
import {
  brandTemplateErrors,
  type BrandDetail,
  type BrandTemplateInput,
} from "@acropora/types";

import { BrandShopPages } from "./brand-shop-pages.js";
import { BrandsRepository } from "./brands.repository.js";
import type {
  BrandAliasDto,
  BrandListQueryDto,
  CreateBrandDto,
  UpdateBrandDto,
} from "./dto/brand.dto.js";

@Injectable()
export class BrandsService {
  constructor(
    private readonly repository: BrandsRepository,
    private readonly shopPages: BrandShopPages,
  ) {}
  list(query: BrandListQueryDto) {
    return this.repository.list(query);
  }
  async detail(id: string) {
    return this.withShopPage(await this.found(id));
  }
  private async found(id: string) {
    const brand = await this.repository.detail(id);
    if (!brand) throw new NotFoundException("A márka nem található.");
    return brand;
  }
  /** Every answer with a brand says where its page in the webshop stands (card 5f75af52). */
  private async withShopPage(brand: BrandDetail): Promise<BrandDetail> {
    return { ...brand, shopPage: await this.shopPages.of(brand) };
  }
  async create(input: CreateBrandDto, actorId: string) {
    try {
      return await this.withShopPage(
        await this.repository.create(input, actorId),
      );
    } catch (error) {
      this.map(error);
    }
  }
  async update(id: string, input: UpdateBrandDto, actorId: string) {
    const before = await this.found(id);
    // the brand page template's rules (card 15b5ad54), one place (`brandTemplateErrors`); the webshop's own image prefix is `BRAND_IMAGE_URL_PREFIX` (its MEDUSA_FILE_BACKEND_URL)
    const templateErrors = brandTemplateErrors(input as BrandTemplateInput, {
      imagePrefix: process.env.BRAND_IMAGE_URL_PREFIX,
    });
    if (templateErrors.length > 0)
      throw new BadRequestException(templateErrors.join(" "));
    let saved: BrandDetail;
    try {
      saved = await this.repository.update(id, input, actorId);
    } catch (error) {
      this.map(error);
    }
    this.shopPages.carry(saved.slug !== before.slug);
    return this.withShopPage(saved);
  }
  async archive(id: string, actorId: string) {
    const brand = await this.found(id);
    if (!brand.isActive) return this.withShopPage(brand);
    try {
      return await this.withShopPage(
        await this.repository.setArchived(id, true, actorId),
      );
    } catch (error) {
      this.map(error);
    }
  }
  async restore(id: string, actorId: string) {
    const brand = await this.found(id);
    if (brand.isActive) return this.withShopPage(brand);
    let saved: BrandDetail;
    try {
      saved = await this.repository.setArchived(id, false, actorId);
    } catch (error) {
      this.map(error);
    }
    this.shopPages.carry();
    return this.withShopPage(saved);
  }
  async addAlias(id: string, input: BrandAliasDto, actorId: string) {
    await this.found(id);
    try {
      return await this.withShopPage(
        await this.repository.addAlias(id, input, actorId),
      );
    } catch (error) {
      this.map(error);
    }
  }
  async updateAlias(
    id: string,
    aliasId: string,
    input: BrandAliasDto,
    actorId: string,
  ) {
    await this.found(id);
    try {
      return await this.withShopPage(
        await this.repository.updateAlias(id, aliasId, input, actorId),
      );
    } catch (error) {
      this.map(error);
    }
  }
  async removeAlias(id: string, aliasId: string, actorId: string) {
    await this.found(id);
    try {
      return await this.withShopPage(
        await this.repository.removeAlias(id, aliasId, actorId),
      );
    } catch (error) {
      this.map(error);
    }
  }
  private map(error: unknown): never {
    if (error instanceof Error && error.message === "STALE_UPDATE")
      throw new ConflictException(
        "A márkát másik felhasználó módosította. Frissítsd az oldalt.",
      );
    if (error instanceof Error && error.message === "CANONICAL_ALIAS")
      throw new BadRequestException("A kanonikus név nem szükséges aliasként.");
    if (error instanceof Error && error.message === "SLUG_TAKEN")
      throw new ConflictException(
        "Ez a név egy másik márka korábbi webshop-címe volt, ezért nem használható: a régi cím átirányítása arra a márkára mutat.",
      );
    if (error instanceof Error && error.message === "IDENTITY_CONFLICT")
      throw new ConflictException(
        "A normalizált identitást már egy másik kanonikus név vagy alias használja.",
      );
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    )
      throw new ConflictException(
        "A normalizált márkanév, slug, alias vagy külső mapping már használatban van.",
      );
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2025"
    )
      throw new NotFoundException("A márka vagy alias nem található.");
    throw error;
  }
}
