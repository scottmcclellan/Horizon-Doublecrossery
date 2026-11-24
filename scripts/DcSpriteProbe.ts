/**
 * TEMPORARY isolated probe (plan task p1-t6).
 *
 * Tests whether an image that Studio registered as a package (listed in
 * .genstudio_asset_refs.json, no .assetmeta) resolves by its @sprites path.
 *
 * NOTHING may import this file, so a failure stays confined to it.
 * Remove this file once the result is recorded.
 */
import { TextureAsset } from 'meta/worlds';

export const DC_SPRITE_PROBE: TextureAsset = new TextureAsset("@sprites/arch.png");
