'use client';

import { SelectField, SelectItem } from '../ui/select';
import { useTranslation } from 'react-i18next';
import { EmojiPicker, type EmojiData, type EmojiPickerListComponents, type SkinTone } from 'frimousse';
import { useT } from '@/i18n/client';

const tones = ['light', 'medium-light', 'medium', 'medium-dark', 'dark'] as const;
const listComponents: Partial<EmojiPickerListComponents> = {
  CategoryHeader: ({ category, ...props }) => <div {...props} className="label-emoji-category">{category.label}</div>,
  Emoji: ({ emoji, ...props }) => <button {...props} type="button" className="label-emoji-option">{emoji.emoji}</button>,
};

async function loadEmojiData(locale: string): Promise<EmojiData> {
  const [data, messages] = await (locale === 'es'
    ? Promise.all([import('emojibase-data/es/data.json'), import('emojibase-data/es/messages.json')])
    : Promise.all([import('emojibase-data/en/data.json'), import('emojibase-data/en/messages.json')]));
  return {
    locale,
    categories: messages.default.groups.map(group => ({ index: group.order, label: group.message })),
    skinTones: Object.fromEntries(messages.default.skinTones.map(tone => [tone.key, tone.message])) as EmojiData['skinTones'],
    emojis: data.default.flatMap(emoji => {
      if (emoji.group === undefined) return [];
      const category = emoji.group;
      const tags = emoji.tags ?? [];
      const skins = emoji.skins?.flatMap(skin => typeof skin.tone === 'number'
        ? [[tones[skin.tone - 1], skin.emoji]] : []);
      const mixedTones = emoji.skins?.filter(skin => Array.isArray(skin.tone)).map(skin => ({
        emoji: skin.emoji, label: skin.label, category, version: skin.version, tags,
      })) ?? [];
      return [{
        emoji: emoji.emoji, label: emoji.label, category, version: emoji.version, tags,
        skins: skins?.length ? Object.fromEntries(skins) as NonNullable<EmojiData['emojis'][number]['skins']> : undefined,
      }, ...mixedTones];
    }),
  };
}

export default function NavigationEmojiPicker({ onSelect }: { onSelect: (emoji: string) => void }) {
  const t = useT();
  const { i18n } = useTranslation();
  const locale = i18n.language === 'en' ? 'en' : 'es';
  return (
    <EmojiPicker.Root className="label-emoji-picker" locale={locale} resolveEmojiData={loadEmojiData} columns={7} onEmojiSelect={({ emoji }) => onSelect(emoji)}>
      <div className="label-emoji-tools">
        <EmojiPicker.Search autoFocus className="input" aria-label={t('Buscar emojis')} placeholder={t('Buscar emojis')} />
        <EmojiPicker.SkinTone>
          {({ skinTone, setSkinTone, skinToneVariations }) => (
            <SelectField aria-label={t('Tono de piel')} value={skinTone} onValueChange={(value) => setSkinTone(value as SkinTone)}>
              {skinToneVariations.map((variation) => (
                <SelectItem key={variation.skinTone} value={variation.skinTone}>{variation.emoji}</SelectItem>
              ))}
            </SelectField>
          )}
        </EmojiPicker.SkinTone>
      </div>
      <EmojiPicker.Viewport className="label-emoji-viewport">
        <EmojiPicker.Loading className="label-emoji-message">{t('Cargando emojis…')}</EmojiPicker.Loading>
        <EmojiPicker.Empty className="label-emoji-message">{t('No se encontraron emojis.')}</EmojiPicker.Empty>
        <EmojiPicker.List components={listComponents} />
      </EmojiPicker.Viewport>
    </EmojiPicker.Root>
  );
}
