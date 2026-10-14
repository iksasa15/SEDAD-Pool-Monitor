import Svg, { Path } from 'react-native-svg';
import { sedad } from '@/constants/colors';

type BrandMarkProps = {
  color?: string;
  size?: number;
};

export function BrandMark({
  color = sedad.blue,
  size = 82,
}: BrandMarkProps) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 120 120"
      fill="none"
      accessibilityLabel="SEDAD pool safety mark"
    >
      <Path
        d="M22 44 60 12l38 32M27 52v50h66V52M36 78q7.5-6.5 15 0t15 0t15 0M36 88q7.5-6.5 15 0t15 0t15 0"
        stroke={color}
        strokeWidth={3.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M50 66.6a3.6 3.6 0 1 0 0-7.2 3.6 3.6 0 0 0 0 7.2ZM57 65c5-4.5 12-4.5 17-1"
        stroke={color}
        strokeWidth={3.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}
