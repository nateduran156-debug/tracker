import { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, AttachmentBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } from 'discord.js';
import sharp from 'sharp';
import pg from 'pg';
import crypto from 'node:crypto';
const {DISCORD_TOKEN, DISCORD_CLIENT_ID, DATABASE_URL}=process.env;
if(!DISCORD_TOKEN||!DISCORD_CLIENT_ID||!DATABASE_URL) throw Error('Set DISCORD_TOKEN, DISCORD_CLIENT_ID and DATABASE_URL');
const db=new pg.Pool({connectionString:DATABASE_URL});
await db.query(`CREATE TABLE IF NOT EXISTS users (id text PRIMARY KEY, roblox text, username text, pending text, alerts boolean DEFAULT false, last_session text, started timestamptz, updated timestamptz);
CREATE TABLE IF NOT EXISTS sessions (id bigserial PRIMARY KEY, user_id text, place text, job text, game text, started timestamptz DEFAULT now(), ended timestamptz);
`);
await db.query(`CREATE TABLE IF NOT EXISTS watches (owner_id text NOT NULL, target_id text NOT NULL, username text NOT NULL, last_session text, PRIMARY KEY(owner_id,target_id));`);
const client=new Client({intents:[GatewayIntentBits.Guilds,GatewayIntentBits.DirectMessages]});
const names=['track','untrack','status','profile','game','history','watchlist','alerts','leaderboard','stats','playtime','sessions','compare','export','help','link','unlink'];
const commands=names.map(n=>{
 let b=new SlashCommandBuilder().setName(n).setDescription(({track:'Track an opted-in Roblox player',untrack:'Stop tracking a player',status:'Show your presence',profile:'Show your linked profile',game:'Show your current game',history:'Show your session history',watchlist:'Show your linked account',alerts:'Toggle your session alerts',leaderboard:'Show your own session totals',stats:'Show your session statistics',playtime:'Show recorded playtime',sessions:'List recorded sessions',compare:'Compare your recent sessions',export:'Export your session records',help:'List commands',link:'Link your Roblox account',unlink:'Remove your account and records'})[n]);
 if(n==='track'||n==='untrack') b.addStringOption(o=>o.setName('username').setDescription('Roblox username').setRequired(true));
 if(n==='link') b.addStringOption(o=>o.setName('username').setDescription('Your Roblox username').setRequired(true));
 if(n==='alerts') b.addBooleanOption(o=>o.setName('enabled').setDescription('Enable DM alerts').setRequired(true));
 return {...b.toJSON(),integration_types:[1],contexts:[1,2]};
});
const api=async(url,opts={})=>{const r=await fetch(url,{...opts,signal:AbortSignal.timeout(12000)});if(!r.ok)throw Error('Roblox API unavailable ('+r.status+')');return r.json()};
const post=(url,data)=>api(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const cut=(s,n)=>String(s??'').slice(0,n);
const user=async id=>(await db.query('SELECT * FROM users WHERE id=$1',[id])).rows[0];
const presence=async id=>{const r=await post('https://presence.roblox.com/v1/presence/users',{userIds:[Number(id)]});return r.userPresences?.[0]||{}};
const profile=async id=>api('https://users.roblox.com/v1/users/'+id);
const game=async p=>{if(!p.universeId)return null;try{const r=await api('https://games.roblox.com/v1/games?universeIds='+p.universeId);return r.data?.[0]||null}catch{return null}};
const mins=t=>t?Math.max(0,Math.floor((Date.now()-new Date(t).getTime())/60000)):0;
async function card(u,p,g,kind='track'){
 const active=p.userPresenceType===2, name=u.username||'Roblox', title=active?(g?.name||'Game session'):(['Offline','Online','In Game','In Studio'][p.userPresenceType]||'Unavailable');
 const state=active?'In Game':title;
 const avatar=await api('https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds='+u.roblox+'&size=150x150&format=Png&isCircular=false').catch(()=>null);
 let pic=null;try{const url=avatar?.data?.[0]?.imageUrl;if(url){const r=await fetch(url,{signal:AbortSignal.timeout(8000)});if(r.ok)pic='data:image/png;base64,'+Buffer.from(await r.arrayBuffer()).toString('base64')}}catch{}
 const text=(x,y,s,size=22,color='#f6f2ff')=>`<text x="${x}" y="${y}" font-family="DejaVu Sans,sans-serif" font-size="${size}" fill="${color}">${esc(s)}</text>`;
 const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="560"><defs><linearGradient id="bg" x2="1" y2="1"><stop stop-color="#171024"/><stop offset="1" stop-color="#09090f"/></linearGradient><clipPath id="av"><circle cx="84" cy="78" r="40"/></clipPath></defs><rect x="4" y="4" width="992" height="552" rx="25" fill="url(#bg)" stroke="#943cff" stroke-width="3"/><circle cx="84" cy="78" r="43" fill="#302047" stroke="#a855f7" stroke-width="3"/>${pic?`<image x="44" y="38" width="80" height="80" href="${pic}" clip-path="url(#av)"/>`:''}${text(145,74,cut(name,23),34)}${text(145,106,'ROBLOX / '+kind.toUpperCase(),16,'#bba5df')}<path d="M40 137 H960" stroke="#44325f"/><rect x="40" y="157" width="200" height="43" rx="12" fill="#172e25"/>${text(55,186,state,23,'#65e7a2')}${text(40,253,cut(title,39),30)}${text(40,293,'Place ID',18,'#bba5df')}${text(40,322,active?(p.placeId||'Unavailable'):'—',22)}${text(40,364,'Server ID',18,'#bba5df')}${text(40,395,active?(p.gameId||'Not shared'):'—',20)}<path d="M40 422 H960" stroke="#44325f"/>${text(40,460,'Session duration',17,'#bba5df')}${text(40,495,active&&u.started?mins(u.started)+' min':'—',25)}${text(390,460,'Last checked',17,'#bba5df')}${text(390,495,new Date().toISOString().slice(11,19)+' UTC',22)}${text(40,535,'Shared session data • Roblox presence',15,'#a78bca')}</svg>`;
 return new AttachmentBuilder(await sharp(Buffer.from(svg)).png().toBuffer(),{name:kind+'.png'});
}
async function sync(u,notify=false){
 const p=await presence(u.roblox), job=p.userPresenceType===2?(p.gameId||''):'', place=String(p.placeId||'');
 const key=job?place+':'+job:'';
 if(key!== (u.last_session||'')){
  await db.query('UPDATE sessions SET ended=now() WHERE user_id=$1 AND ended IS NULL',[u.id]);
  if(key)await db.query('INSERT INTO sessions(user_id,place,job,game) VALUES($1,$2,$3,$4)',[u.id,place,job,p.lastLocation||'Game session']);
  await db.query('UPDATE users SET last_session=$2,started=CASE WHEN $2=\'\' THEN NULL ELSE now() END,updated=now() WHERE id=$1',[u.id,key]);
  u=await user(u.id);
  if(notify&&u.alerts&&key){try{const dest=await client.users.fetch(u.id);await dest.send({content:'Your shared Roblox session changed.',files:[await card(u,p,await game(p))]})}catch{}}
 }else await db.query('UPDATE users SET updated=now() WHERE id=$1',[u.id]);
 return {u,p};
}
const buttons=()=>new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('refresh').setLabel('Refresh').setStyle(ButtonStyle.Primary),new ButtonBuilder().setCustomId('history').setLabel('History').setStyle(ButtonStyle.Secondary));
async function history(id){return (await db.query('SELECT * FROM sessions WHERE user_id=$1 ORDER BY id DESC LIMIT 10',[id])).rows}
async function handle(i){
 const id=i.user.id, n=i.commandName||i.customId;
 await i.deferReply({flags:MessageFlags.Ephemeral});
 const reply=x=>i.editReply(typeof x==='string'?{content:x}:x);
 let u=await user(id);
 if(n==='help')return reply('Commands: '+names.map(x=>'/'+x).join(', ')+'\nLink your own Roblox account with /link first. Alerts are sent to your DMs.');
 if(n==='link' && u?.pending){
  const name=i.options.getString('username',true);
  const a=await profile(u.roblox);
  if(a.name.toLowerCase()!==name.toLowerCase())return reply('Use the same username to verify.');
  if(!a.description?.includes(u.pending))return reply('Verification code not found in your profile description. Add it and retry /link.');
  await db.query('UPDATE users SET pending=NULL WHERE id=$1',[id]);return reply('Account verified. You can remove the code from your profile.');
 }
 if(n==='link'){
  const name=i.options.getString('username',true);
  const r=await post('https://users.roblox.com/v1/usernames/users',{usernames:[name],excludeBannedUsers:true});const a=r.data?.[0];if(!a)return reply('Roblox user not found.');
  if(u?.roblox)return reply('Use /unlink before linking another account.');
  const code='tracker-'+crypto.randomBytes(8).toString('hex');
  await db.query('INSERT INTO users(id,roblox,username,pending) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET roblox=EXCLUDED.roblox,username=EXCLUDED.username,pending=EXCLUDED.pending',[id,String(a.id),a.name,code]);
  return reply('To verify ownership, put this code in your Roblox profile description: `'+code+'`. Then run /link again with the same username to verify.');
 }
 if(n==='track'||n==='untrack'){
 const name=i.options.getString('username',true);
 const r=await post('https://users.roblox.com/v1/usernames/users',{usernames:[name],excludeBannedUsers:true});
 const a=r.data?.[0];if(!a)return reply('Roblox user not found.');
 const target=String(a.id);
 if(n==='untrack'){await db.query('DELETE FROM watches WHERE owner_id=$1 AND target_id=$2',[id,target]);return reply('Stopped tracking '+a.name+'.');}
 const shared=(await db.query('SELECT * FROM users WHERE roblox=$1 AND pending IS NULL LIMIT 1',[target])).rows[0];
 if(!shared)return reply('This player must verify their own account with /link before they can be tracked.');
 if(shared.id===id)return reply('Choose another player.');
 const p=await presence(target);const key=p.userPresenceType===2&&p.gameId?String(p.placeId||'')+':'+p.gameId:'';
 await db.query('INSERT INTO watches(owner_id,target_id,username,last_session) VALUES($1,$2,$3,$4) ON CONFLICT(owner_id,target_id) DO NOTHING',[id,target,a.name,key]);
 return reply('Tracking '+a.name+'. Session changes will be sent to your DMs when available.');
 }
 if(n==='watchlist'){
 const rows=(await db.query('SELECT username FROM watches WHERE owner_id=$1 ORDER BY username',[id])).rows;
 return reply(rows.length?rows.map(x=>x.username).join('\\n'):'No players tracked. Use /track.');
 }
 if(!u?.roblox)return reply('Link your own Roblox account with /link first.');
 if(u.pending){
  if(n!=='link')return reply('Finish verification by running /link with the same username.');
  const a=await profile(u.roblox);if(!a.description?.includes(u.pending))return reply('Verification code not found in your profile description. Add it and retry /link.');
  await db.query('UPDATE users SET pending=NULL WHERE id=$1',[id]);return reply('Account verified. You can remove the code from your profile.');
 }
 if(n==='unlink'){await db.query('DELETE FROM watches WHERE target_id=$1 OR owner_id=$2',[u.roblox,id]);await db.query('DELETE FROM sessions WHERE user_id=$1',[id]);await db.query('DELETE FROM users WHERE id=$1',[id]);return reply('Account and session records removed.')}
 if(n==='alerts'){await db.query('UPDATE users SET alerts=$2 WHERE id=$1',[id,i.options.getBoolean('enabled',true)]);return reply('DM alerts updated. Make sure your Discord DMs are open.')}
 if(n==='watchlist')return reply('Linked account: '+u.username+' (only your verified account is tracked).');
 if(['history','sessions','export','stats','playtime','leaderboard','compare'].includes(n)){
  const rows=await history(id);
  if(n==='export')return reply({files:[new AttachmentBuilder(Buffer.from(JSON.stringify(rows,null,2)),{name:'sessions.json'})]});
  if(['history','sessions'].includes(n))return reply(rows.length?rows.map(r=>`${r.game} • ${new Date(r.started).toISOString()} • ${r.ended?Math.round((new Date(r.ended)-new Date(r.started))/60000)+'m':'active'}`).join('\n'):'No recorded sessions yet.');
  const s=(await db.query("SELECT count(*)::int AS count, coalesce(sum(extract(epoch from (coalesce(ended,now())-started))),0)::int AS seconds FROM sessions WHERE user_id=$1",[id])).rows[0];
  return reply('Your recorded sessions: '+s.count+'\nRecorded playtime: '+Math.floor(s.seconds/60)+' minutes. Global rankings and comparisons are not available.');
 }
 const result=await sync(u);u=result.u;const p=result.p,g=await game(p);
 return reply({files:[await card(u,p,g,n==='refresh'?'track':n)],components:[buttons()]});
}
client.on('interactionCreate',async i=>{if(!i.isChatInputCommand()&&!i.isButton())return;try{await handle(i)}catch(e){console.error(e.message);try{if(i.deferred||i.replied)await i.editReply({content:'Could not complete the request. Try again later.'});else await i.reply({content:'Could not complete the request.',flags:MessageFlags.Ephemeral})}catch{}}});
async function pollWatches(){
 const rows=(await db.query('SELECT w.* FROM watches w JOIN users u ON u.roblox=w.target_id AND u.pending IS NULL')).rows;
 for(const w of rows){try{
 const p=await presence(w.target_id);const key=p.userPresenceType===2&&p.gameId?String(p.placeId||'')+':'+p.gameId:'';
 if(key!== (w.last_session||'')){
 await db.query('UPDATE watches SET last_session=$3 WHERE owner_id=$1 AND target_id=$2',[w.owner_id,w.target_id,key]);
 if(key){const dest=await client.users.fetch(w.owner_id);await dest.send({content:w.username+' joined or switched games.',files:[await card({username:w.username,roblox:w.target_id},p,await game(p))]});}
 }
 }catch(e){console.error('Watch:',e.message)}}
}
let polling=false;
client.once('ready',async()=>{
 console.log('Tracker ready');
 await new REST({version:'10'}).setToken(DISCORD_TOKEN).put(Routes.applicationCommands(DISCORD_CLIENT_ID),{body:commands});
 setInterval(async()=>{if(polling)return;polling=true;try{await pollWatches();const rows=(await db.query('SELECT * FROM users WHERE pending IS NULL AND alerts=true')).rows;for(const u of rows){try{await sync(u,true)}catch(e){console.error(e.message)}await new Promise(r=>setTimeout(r,1200))}}finally{polling=false}},60000);
});
await client.login(DISCORD_TOKEN);
