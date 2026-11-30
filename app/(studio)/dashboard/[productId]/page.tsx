import { notFound, redirect } from 'next/navigation';
import { getProduct } from '@/features/products/registry';
import { createClient, hasSupabaseConfig } from '@/lib/supabase/server';
import SatvicFluidDashboard from '@/features/products/satvic-fluid/client/SatvicFluidDashboard';
import { getProfileAvatarId } from '@/features/auth/profile-avatar';

export default async function ProductDashboardPage({ params }: { params: Promise<{ productId: string }> }) {
  if (!hasSupabaseConfig()) redirect('/login?setup=missing');
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/login');
  const { data: profile, error } = await supabase.from('profiles').select('role').eq('user_id', user.id).maybeSingle();
  if (error) redirect('/login?setup=profile-table');
  if (!profile) redirect('/onboarding');
  if (profile.role === 'Video Manager') redirect('/video-manager');

  const { productId } = await params;
  if (productId === 'satvic-fluid') redirect('/dashboard/satvic-movement');
  const product = getProduct(productId);
  if (!product?.channelId) notFound();

  return <SatvicFluidDashboard productId={product.channelId} initialAccountEmail={user.email ?? ''} initialAccountAvatar={getProfileAvatarId(user.user_metadata?.avatar_id)} initialAccountUserId={user.id} />;
}
