import { route } from '../router.js';
import { ANGLES, ASPECT_RATIOS, RESOLUTIONS, imageModels, keyframeDefaults, videoModels } from '../../../models.config.js';
import { dailyLimitUsd, spentLast24h } from '../spend.js';

route('GET', '/config', async () => ({
  aspectRatios: ASPECT_RATIOS,
  resolutions: RESOLUTIONS,
  angles: ANGLES,
  imageModels,
  keyframeDefaults,
  videoModels,
  spend: { limitUsd: dailyLimitUsd(), spent24hUsd: await spentLast24h() },
}));
