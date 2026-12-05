import React, { useState } from 'react';
import { MdClose } from 'react-icons/md';
import { useTranslation } from '@/hooks/useTranslation';
import { TTSHighlightGranularity } from '@/services/tts/types';
import { BoxedList, SettingsRow, AdwaitaSelect } from '../primitives';
import ColorInput from './ColorInput';

export type TTSHighlightStyle =
  | 'highlight'
  | 'underline'
  | 'strikethrough'
  | 'squiggly'
  | 'outline';

interface TTSHighlightStyleEditorProps {
  granularity: TTSHighlightGranularity;
  style: TTSHighlightStyle;
  color: string;
  customColors: string[];
  onGranularityChange: (granularity: TTSHighlightGranularity) => void;
  onStyleChange: (style: TTSHighlightStyle) => void;
  onColorChange: (color: string) => void;
  onCustomColorsChange: (colors: string[]) => void;
}

const TTSHighlightStyleEditor: React.FC<TTSHighlightStyleEditorProps> = ({
  granularity,
  style,
  color,
  customColors,
  onGranularityChange,
  onStyleChange,
  onColorChange,
  onCustomColorsChange,
}) => {
  const _ = useTranslation();
  const [editing, setEditing] = useState(false);

  const defaultQuickColors = [
    { color: '#FFD700', label: 'Gold' },
    { color: '#00CED1', label: 'Cyan' },
    { color: '#FF69B4', label: 'Pink' },
    { color: '#90EE90', label: 'Green' },
    { color: '#FFA500', label: 'Orange' },
  ];

  // Pin the current color to the user's Quick Colors palette. Validates
  // the hex first so partial typing (e.g. "#7a") doesn't get saved, and
  // skips colors that are already in the palette.
  const isValidHex = (c: string) => /^#[0-9a-fA-F]{6}$/.test(c);
  const handleAddCustomColor = () => {
    if (
      isValidHex(color) &&
      !customColors.includes(color) &&
      !defaultQuickColors.some((c) => c.color === color)
    ) {
      const updatedColors = [...customColors, color];
      onCustomColorsChange(updatedColors);
    }
  };

  const handleDeleteCustomColor = (colorToDelete: string) => {
    const updatedColors = customColors.filter((c) => c !== colorToDelete);
    if (!updatedColors.length) setEditing(false);
    onCustomColorsChange(updatedColors);
  };

  return (
    <BoxedList title={_('TTS Highlighting')}>
      <SettingsRow label={_('Granularity')}>
        <AdwaitaSelect
          value={granularity}
          onChange={(v) => onGranularityChange(v as TTSHighlightGranularity)}
          ariaLabel={_('Granularity')}
          options={[
            { value: 'word', label: _('Word') },
            { value: 'sentence', label: _('Sentence') },
          ]}
        />
      </SettingsRow>

      <SettingsRow label={_('Style')}>
        <AdwaitaSelect
          value={style}
          onChange={(v) => onStyleChange(v as TTSHighlightStyle)}
          ariaLabel={_('Style')}
          options={[
            { value: 'highlight', label: _('Highlighter') },
            { value: 'underline', label: _('Underline') },
            { value: 'strikethrough', label: _('Strikethrough') },
            { value: 'squiggly', label: _('Squiggly') },
            { value: 'outline', label: _('Outline') },
          ]}
        />
      </SettingsRow>

      <SettingsRow label={_('Color')}>
        <ColorInput
          label={_('Choose color')}
          value={color}
          showPickerIcon
          pickerPosition='right'
          onChange={onColorChange}
          onCommit={handleAddCustomColor}
        />
      </SettingsRow>

      <SettingsRow label={_('Quick Colors')}>
        <div className='my-4 flex max-w-[65%] flex-wrap content-center items-center justify-end gap-2'>
          {defaultQuickColors.map(({ color: quickColor }) => (
            <button
              key={quickColor}
              type='button'
              aria-label={quickColor}
              onClick={() => onColorChange(quickColor)}
              className={`touch-control border-base-300 h-7 w-7 rounded-full border-2 ${
                color === quickColor ? 'ring-2 ring-indigo-500 ring-offset-1' : ''
              }`}
              style={{ backgroundColor: quickColor }}
            />
          ))}

          {customColors.map((customColor) => (
            <div key={customColor} className='flex flex-col items-center gap-2'>
              <button
                type='button'
                aria-label={customColor}
                onClick={() => onColorChange(customColor)}
                className={`touch-control border-base-300 h-7 w-7 rounded-full border-2 ${
                  color === customColor ? 'ring-2 ring-indigo-500 ring-offset-1' : ''
                }`}
                style={{ backgroundColor: customColor }}
              />
              {editing && (
                <button
                  type='button'
                  onClick={() => handleDeleteCustomColor(customColor)}
                  aria-label={`${_('Delete')} ${customColor}`}
                  className='btn btn-ghost btn-square size-11 text-error eink-bordered'
                  title={_('Delete')}
                >
                  <MdClose size={20} />
                </button>
              )}
            </div>
          ))}
          {customColors.length > 0 && (
            <button
              type='button'
              aria-pressed={editing}
              className='btn btn-ghost min-h-11'
              onClick={() => setEditing(!editing)}
            >
              {editing ? _('Done') : _('Edit')}
            </button>
          )}
        </div>
      </SettingsRow>
    </BoxedList>
  );
};

export default TTSHighlightStyleEditor;
