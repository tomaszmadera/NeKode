const ci = process.env.CI?.trim().toLowerCase()
export const localWindows = process.platform === 'win32' && (!ci || ci === 'false' || ci === '0')
