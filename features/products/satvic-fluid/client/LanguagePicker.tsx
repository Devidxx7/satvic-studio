'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';

type LanguagePickerProps = {
  sourceLanguage: string;
  sourceOptions: string[];
  targetOptions: string[];
  selectedTargets: string[];
  targetMode: 'single' | 'multiple';
  disabled: boolean;
  onSourceChange: (language: string) => void;
  onTargetsChange: (languages: string[]) => void;
};

const suggestedSourceLanguages = ['English', 'Hindi', 'Tamil', 'Telugu'];

export default function LanguagePicker({
  sourceLanguage,
  sourceOptions,
  targetOptions,
  selectedTargets,
  targetMode,
  disabled,
  onSourceChange,
  onTargetsChange,
}: LanguagePickerProps) {
  const [openPicker, setOpenPicker] = useState<'source' | 'target' | null>(null);
  const [query, setQuery] = useState('');
  const pickerRef = useRef<HTMLDivElement>(null);
  const sourceTriggerRef = useRef<HTMLButtonElement>(null);
  const targetTriggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!openPicker) return;

    function handlePointerDown(event: PointerEvent) {
      if (event.target instanceof Node && !pickerRef.current?.contains(event.target)) {
        setOpenPicker(null);
        setQuery('');
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      const activePicker = openPicker;
      setOpenPicker(null);
      setQuery('');
      window.requestAnimationFrame(() => {
        (activePicker === 'source' ? sourceTriggerRef : targetTriggerRef).current?.focus();
      });
    }

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openPicker]);

  const normalizedQuery = query.trim().toLowerCase();
  const filteredSourceOptions = sourceOptions.filter(language => language.toLowerCase().includes(normalizedQuery));
  const automaticOption = !normalizedQuery && filteredSourceOptions.includes('Auto-detect');
  const suggestedOptions = normalizedQuery
    ? []
    : suggestedSourceLanguages.filter(language => filteredSourceOptions.includes(language));
  const otherSourceOptions = filteredSourceOptions.filter(language => !(language === 'Auto-detect' && !normalizedQuery) && !suggestedOptions.includes(language));
  const filteredTargetOptions = targetOptions.filter(language => language.toLowerCase().includes(normalizedQuery));
  const targetSummary = selectedTargets.length
    ? selectedTargets.join(', ')
    : targetMode === 'multiple' ? 'Select target languages' : 'Select target language';

  function togglePicker(picker: 'source' | 'target') {
    if (openPicker === picker) {
      setOpenPicker(null);
      setQuery('');
      (picker === 'source' ? sourceTriggerRef : targetTriggerRef).current?.focus();
      return;
    }
    setQuery('');
    setOpenPicker(picker);
  }

  function closePicker() {
    setOpenPicker(null);
    setQuery('');
  }

  function chooseSource(language: string) {
    onSourceChange(language);
    closePicker();
    window.requestAnimationFrame(() => sourceTriggerRef.current?.focus());
  }

  function toggleTarget(language: string) {
    const nextLanguages = selectedTargets.includes(language)
      ? selectedTargets.filter(selected => selected !== language)
      : [...selectedTargets, language];
    onTargetsChange(nextLanguages);
  }

  return (
    <div className="language-fields" ref={pickerRef}>
      <div className={`field-label language-picker-field${openPicker === 'source' ? ' is-open' : ''}`}>
        <span className="language-picker-label">Source language</span>
        <button
          ref={sourceTriggerRef}
          type="button"
          className="language-picker-trigger"
          disabled={disabled}
          aria-label={`Source language: ${sourceLanguage}`}
          aria-expanded={openPicker === 'source'}
          aria-controls="source-language-picker"
          onClick={() => togglePicker('source')}
        >
          <span className="language-picker-value">{sourceLanguage}</span>
          <ChevronDown size={17} aria-hidden="true"/>
        </button>
        {openPicker === 'source' && (
          <div className="language-picker-menu source" id="source-language-picker" role="group" aria-label="Choose source language">
            <label className="language-picker-search">
              <Search size={16} aria-hidden="true"/>
              <input
                autoFocus
                type="search"
                value={query}
                onChange={event => setQuery(event.target.value)}
                placeholder="Search languages"
                aria-label="Search source languages"
              />
            </label>
            <div className="language-picker-options">
              {automaticOption && (
                <>
                  <span className="language-picker-section-label">Automatic</span>
                  <button
                    type="button"
                    className={`language-picker-option${sourceLanguage === 'Auto-detect' ? ' selected' : ''}`}
                    disabled={disabled}
                    aria-pressed={sourceLanguage === 'Auto-detect'}
                    onClick={() => chooseSource('Auto-detect')}
                  >
                    <span className="language-picker-option-name">Auto-detect</span>
                    {sourceLanguage === 'Auto-detect' && <Check size={16} aria-hidden="true"/>}
                  </button>
                </>
              )}
              {suggestedOptions.length > 0 && (
                <>
                  <span className="language-picker-section-label">Suggested</span>
                  {suggestedOptions.map(language => (
                    <button
                      type="button"
                      key={language}
                      className={`language-picker-option${sourceLanguage === language ? ' selected' : ''}`}
                      disabled={disabled}
                      aria-pressed={sourceLanguage === language}
                      onClick={() => chooseSource(language)}
                    >
                      <span className={`language-picker-dot tone-${sourceOptions.indexOf(language) % 6}`} aria-hidden="true"/>
                      <span className="language-picker-option-name">{language}</span>
                      {sourceLanguage === language && <Check size={16} aria-hidden="true"/>}
                    </button>
                  ))}
                </>
              )}
              {otherSourceOptions.length > 0 && (
                <>
                  <span className="language-picker-section-label">{normalizedQuery ? 'Matches' : 'All languages'}</span>
                  {otherSourceOptions.map(language => (
                    <button
                      type="button"
                      key={language}
                      className={`language-picker-option${sourceLanguage === language ? ' selected' : ''}`}
                      disabled={disabled}
                      aria-pressed={sourceLanguage === language}
                      onClick={() => chooseSource(language)}
                    >
                      <span className={`language-picker-dot tone-${sourceOptions.indexOf(language) % 6}`} aria-hidden="true"/>
                      <span className="language-picker-option-name">{language}</span>
                      {sourceLanguage === language && <Check size={16} aria-hidden="true"/>}
                    </button>
                  ))}
                </>
              )}
              {!filteredSourceOptions.length && <span className="language-picker-empty">No languages found.</span>}
            </div>
          </div>
        )}
      </div>

      <div className={`field-label language-picker-field${openPicker === 'target' ? ' is-open' : ''}`}>
        <span className="language-picker-label">Target languages</span>
        <button
          ref={targetTriggerRef}
          type="button"
          className="language-picker-trigger"
          disabled={disabled}
          aria-label={`Target languages: ${targetSummary}`}
          aria-expanded={openPicker === 'target'}
          aria-controls="target-language-picker"
          onClick={() => togglePicker('target')}
        >
          <span className={`language-picker-value${selectedTargets.length ? '' : ' placeholder'}`} title={targetSummary}>
            {targetSummary}
          </span>
          <ChevronDown size={17} aria-hidden="true"/>
        </button>
        {openPicker === 'target' && (
          <div className="language-picker-menu target" id="target-language-picker" role="group" aria-label="Choose target languages">
            <label className="language-picker-search">
              <Search size={16} aria-hidden="true"/>
              <input
                autoFocus
                type="search"
                value={query}
                onChange={event => setQuery(event.target.value)}
                placeholder="Search languages"
                aria-label="Search target languages"
              />
            </label>
            <div className="language-picker-options">
              {filteredTargetOptions.map(language => {
                const selected = selectedTargets.includes(language);
                return targetMode === 'multiple' ? (
                  <label key={language} className={`language-picker-option target-option${selected ? ' selected' : ''}`}>
                    <input
                      type="checkbox"
                      checked={selected}
                      disabled={disabled}
                      onChange={() => toggleTarget(language)}
                      aria-label={language}
                    />
                    <span className="language-picker-check">{selected && <Check size={13} aria-hidden="true"/>}</span>
                    <span className={`language-picker-dot tone-${targetOptions.indexOf(language) % 6}`} aria-hidden="true"/>
                    <span className="language-picker-option-name">{language}</span>
                  </label>
                ) : (
                  <button
                    type="button"
                    key={language}
                    className={`language-picker-option${selected ? ' selected' : ''}`}
                    disabled={disabled}
                    aria-pressed={selected}
                    onClick={() => {
                      onTargetsChange([language]);
                      closePicker();
                      window.requestAnimationFrame(() => targetTriggerRef.current?.focus());
                    }}
                  >
                    <span className={`language-picker-dot tone-${targetOptions.indexOf(language) % 6}`} aria-hidden="true"/>
                    <span className="language-picker-option-name">{language}</span>
                    {selected && <Check size={16} aria-hidden="true"/>}
                  </button>
                );
              })}
              {!filteredTargetOptions.length && <span className="language-picker-empty">No languages found.</span>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
