export default () => {
  // Session cookie that remembers the visitor's own choice. No default: with one,
  // useCookie would also write the cookie on every first visit. It is set only
  // when the visitor toggles the theme; no cookie reads as light mode.
  const cookie = useCookie<boolean | undefined>('dark-mode')
  const darkMode = computed<boolean>({
    get: () => cookie.value === true,
    set: (value) => {
      cookie.value = value
    },
  })

  const getThemeStyle = () => {
    const { globalSettings } = useGlobalSettings()
    if (!globalSettings.value?.quasarTheme) return null
    return `:root { ${Object.entries(globalSettings.value?.quasarTheme)
      .map(([key, val]) => `--q-${key}: ${val};`)
      .join('')} }`
  }

  return {
    themeStyle: getThemeStyle(),
    darkMode,
  }
}
