import { useMediaQuery } from 'react-responsive';

// use desktop size as base size
export const useResponsiveSize = (baseSize: number) => {
  const isPhone = useMediaQuery({ maxWidth: 480 });
  const isTablet = useMediaQuery({ minWidth: 481, maxWidth: 1024 });
  const isTouchScreen = useMediaQuery({ query: '(pointer: coarse)' });
  if (isPhone || isTablet || isTouchScreen) return baseSize * 1.25;
  return baseSize;
};

export const useDefaultIconSize = () => {
  return useResponsiveSize(20);
};
