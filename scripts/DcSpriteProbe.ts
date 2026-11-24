/**
 * TEMPORARY isolated probe (plan task p1-t6).
 *
 * Tests whether an image that Studio registered as a package (listed in
 * .genstudio_asset_refs.json, no .assetmeta) resolves by its @sprites path.
 *
 * Imported ONLY by DcGameComponent.ts (step two of the test), so a failure stays confined to these two files.
 * Remove this file once the result is recorded.
 */
import { TextureAsset } from 'meta/worlds';

export const DC_SPRITE_PROBE: TextureAsset = new TextureAsset("trashbyrdsteam/arch_png_fe275be7@arch.png");
