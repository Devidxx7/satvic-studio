export const SATVIC_CHANNELS = [
  { id: 'satvic-movement', name: 'Satvic Movement', handle: '@SatvicMovement', description: 'Holistic health and lifestyle' },
  { id: 'satvic-yoga', name: 'Satvic Yoga', handle: '@satvicyoga', description: 'Yoga, breathwork, and meditation' },
  { id: 'satvic-youth', name: 'Satvic Youth', handle: '@satvicyouth', description: 'Content for younger audiences' },
  { id: 'satvic-food', name: 'Satvic Food', handle: '@Satvic.food.channel', description: 'Satvic recipes and plant-based meals' },
] as const;

export type ChannelId = typeof SATVIC_CHANNELS[number]['id'];
export type ProductId = ChannelId | 'video-manager';

export type ProductFeature = {
  id: string;
  label: string;
  icon: 'plus' | 'workflow' | 'calculator';
  videoTypes?: ('short' | 'long')[];
};

export type ProductDefinition = {
  id: ProductId;
  name: string;
  description: string;
  href: string;
  icon: 'audio' | 'video' | 'channel';
  channelId?: ChannelId;
  groups: { label: string; features: ProductFeature[] }[];
};

const channelFeatures: ProductDefinition['groups'] = [
  { label: '', features: [
    { id: 'generate-sarvam', label: 'Generate with Sarvam', icon: 'plus', videoTypes: ['short', 'long'] },
    { id: 'start-review', label: 'Start a review', icon: 'workflow', videoTypes: ['short', 'long'] },
    { id: 'cost-estimate', label: 'Cost estimate', icon: 'calculator' },
  ] },
];

export const products: ProductDefinition[] = [
  ...SATVIC_CHANNELS.map(channel => ({
    id: channel.id,
    channelId: channel.id,
    name: channel.name,
    description: channel.description,
    href: `/dashboard/${channel.id}`,
    icon: 'channel' as const,
    groups: channelFeatures,
  })),
  {
    id: 'video-manager',
    name: 'Create Job',
    description: 'Video Manager',
    href: '/video-manager',
    icon: 'video',
    groups: [
      { label: '', features: [
        { id: 'create-job', label: 'Create dub job', icon: 'plus' },
        { id: 'request-status', label: 'Request status', icon: 'workflow' },
      ] },
    ],
  },
];

export function getProduct(productId: string) {
  return products.find(product => product.id === productId);
}

export function getChannel(channelId: string) {
  return SATVIC_CHANNELS.find(channel => channel.id === channelId);
}

export function isChannelId(channelId: unknown): channelId is ChannelId {
  return typeof channelId === 'string' && SATVIC_CHANNELS.some(channel => channel.id === channelId);
}
