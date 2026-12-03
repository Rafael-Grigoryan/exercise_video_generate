// Video provider adapters by `adapter` key from models.config.js.
import * as geminiOmni from './gemini-omni.js';
import * as aiGateway from './ai-gateway.js';
import * as fal from './fal.js';

const adapters = { 'gemini-omni': geminiOmni, 'ai-gateway': aiGateway, fal };

export function getAdapter(model) {
  const a = adapters[model.adapter];
  if (!a) throw new Error(`Нет адаптера "${model.adapter}" для модели ${model.id}`);
  return a;
}
