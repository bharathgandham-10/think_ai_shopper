-- profiles
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  display_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

create policy "profiles_select_own" on public.profiles
  for select to authenticated using (auth.uid() = id);
create policy "profiles_update_own" on public.profiles
  for update to authenticated using (auth.uid() = id);
create policy "profiles_insert_own" on public.profiles
  for insert to authenticated with check (auth.uid() = id);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, display_name)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1))
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger profiles_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

-- products (publicly readable catalog)
create table public.products (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  name text not null,
  description text not null,
  price_cents integer not null check (price_cents >= 0),
  category text not null check (category in ('men','women','accessories')),
  image_url text not null,
  sizes text[] not null default '{}',
  badge text,
  trending boolean not null default false,
  featured boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.products enable row level security;

create policy "products_public_read" on public.products
  for select to anon, authenticated using (true);

-- cart_items
create table public.cart_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  size text not null,
  quantity integer not null default 1 check (quantity > 0),
  created_at timestamptz not null default now(),
  unique (user_id, product_id, size)
);

alter table public.cart_items enable row level security;

create policy "cart_select_own" on public.cart_items
  for select to authenticated using (auth.uid() = user_id);
create policy "cart_insert_own" on public.cart_items
  for insert to authenticated with check (auth.uid() = user_id);
create policy "cart_update_own" on public.cart_items
  for update to authenticated using (auth.uid() = user_id);
create policy "cart_delete_own" on public.cart_items
  for delete to authenticated using (auth.uid() = user_id);

-- orders + order_items
create table public.orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  total_cents integer not null,
  status text not null default 'paid' check (status in ('paid','shipped','delivered','cancelled')),
  created_at timestamptz not null default now()
);

alter table public.orders enable row level security;

create policy "orders_select_own" on public.orders
  for select to authenticated using (auth.uid() = user_id);
create policy "orders_insert_own" on public.orders
  for insert to authenticated with check (auth.uid() = user_id);

create table public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  product_id uuid not null references public.products(id),
  product_name text not null,
  size text not null,
  quantity integer not null,
  price_cents integer not null
);

alter table public.order_items enable row level security;

create policy "order_items_select_own" on public.order_items
  for select to authenticated using (
    exists (select 1 from public.orders o where o.id = order_id and o.user_id = auth.uid())
  );
create policy "order_items_insert_own" on public.order_items
  for insert to authenticated with check (
    exists (select 1 from public.orders o where o.id = order_id and o.user_id = auth.uid())
  );

-- chat_conversations + chat_messages
create table public.chat_conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade,
  guest_session_id text,
  title text default 'New chat',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (user_id is not null or guest_session_id is not null)
);

alter table public.chat_conversations enable row level security;

create policy "convo_select_own" on public.chat_conversations
  for select to authenticated using (auth.uid() = user_id);
create policy "convo_insert_own" on public.chat_conversations
  for insert to authenticated with check (auth.uid() = user_id);
create policy "convo_update_own" on public.chat_conversations
  for update to authenticated using (auth.uid() = user_id);

create table public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.chat_conversations(id) on delete cascade,
  role text not null check (role in ('user','assistant','system')),
  content text not null,
  product_refs jsonb,
  created_at timestamptz not null default now()
);

alter table public.chat_messages enable row level security;

create policy "msg_select_own" on public.chat_messages
  for select to authenticated using (
    exists (select 1 from public.chat_conversations c
            where c.id = conversation_id and c.user_id = auth.uid())
  );
create policy "msg_insert_own" on public.chat_messages
  for insert to authenticated with check (
    exists (select 1 from public.chat_conversations c
            where c.id = conversation_id and c.user_id = auth.uid())
  );