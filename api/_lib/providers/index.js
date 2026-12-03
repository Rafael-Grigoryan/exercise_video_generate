// Video provider adapters by `adapter` key from models.config.js.
import * as geminiOmni from './gemini-omni.js';

const adapters = { 'gemini-omni': geminiOmni };

export function getAdapter(model) {
  const a = adapters[model.adapter];
  if (!a) throw new Error(`Нет адаптера "${model.adapter}" для модели ${model.id}`);
  return a;
}
