//! Public CLI contract. Internal engine requests never cross this boundary.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
pub mod pipe;

pub const VERSION: u8 = 1;
pub const MAX_REQUEST: usize = 32 * 1024;
pub const MAX_REPLY: usize = 4 * 1024 * 1024;
pub type Result<T> = std::result::Result<T, Failure>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Call {
    pub schema_version: u8,
    pub request_id: String,
    pub command: String,
    pub args: BTreeMap<String, String>,
    pub interactive: bool,
    pub dry_run: bool,
    pub wait: bool,
    pub timeout: u32,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Failure {
    pub code: String,
    pub message: String,
    pub retryable: bool,
}
pub fn fail(code: &str, message: &str) -> Failure {
    Failure {
        code: code.into(),
        message: message.into(),
        retryable: matches!(code, "BUSY" | "CONFLICT" | "UNAVAILABLE"),
    }
}
pub fn invalid() -> Failure {
    fail("INVALID_ARGUMENT", "Invalid argument. See mawe schema.")
}
impl Failure {
    pub fn exit(&self) -> u8 {
        match self.code.as_str() {
            "INVALID_ARGUMENT" | "UNSUPPORTED" => 2,
            "NOT_FOUND" => 3,
            "APPROVAL_REQUIRED" | "DENIED" => 4,
            "BUSY" | "CONFLICT" => 5,
            "UNAVAILABLE" | "PROTOCOL" => 6,
            "TIMEOUT" | "UNKNOWN_OUTCOME" => 7,
            _ => 1,
        }
    }
}
pub fn reply(id: &str, result: Result<Value>) -> Value {
    match result {
        Ok(data) => json!({"schemaVersion":VERSION,"requestId":id,"ok":true,"data":data}),
        Err(error) => json!({"schemaVersion":VERSION,"requestId":id,"ok":false,"error":error}),
    }
}
pub fn request_id() -> String {
    uuid::Uuid::new_v4().to_string()
}
#[derive(Copy, Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Policy {
    Read,
    Direct,
    Confirm,
    Form,
}
use Policy::*;
#[derive(Debug, Serialize)]
pub struct Spec {
    pub command: &'static str,
    pub fields: &'static str,
    pub policy: Policy,
}
impl Spec {
    pub fn fields(&self) -> impl Iterator<Item = (&'static str, bool)> {
        self.fields
            .split_whitespace()
            .map(|x| (x.trim_end_matches('?'), !x.ends_with('?')))
    }
}
macro_rules! catalog {($($cmd:literal, $fields:literal, $kind:ident;)*)=>{
 pub static COMMANDS:&[Spec]=&[$(Spec{command:$cmd,fields:$fields,policy:$kind},)*];
}}
catalog! {
 "instance list","app?",Read;
 "instance get","id",Read;
 "instance start","id",Direct;
 "instance focus","id",Direct;
 "instance stop","id",Confirm;
 "instance restart","id",Confirm;
 "instance force-stop","id",Confirm;
 "instance appearance","id",Confirm;
 "instance create","app name color? note?",Confirm;
 "instance attach","app name root color? note?",Confirm;
 "instance edit","id name? color? note?",Confirm;
 "instance reorder","ids",Confirm;
 "instance remove","id",Confirm;
 "source list","",Read;
 "source discover","",Confirm;
 "source review","apps",Confirm;
 "source show","app",Confirm;
 "source hide","app",Confirm;
 "source set-root","app root",Confirm;
 "process list","profile?",Read;
 "status","",Read;
 "doctor","",Read;
 "logs","limit? request-id?",Read;
 "config get","",Read;
 "config set","theme? locale? close-behavior? default-root? default-proxy? url?",Confirm;
 "config restore","",Confirm;
 "config reset","",Confirm;
 "proxy get","id",Read;
 "proxy test","id",Confirm;
 "proxy set","id mode url?",Confirm;
 "shortcut create","id name? replace?",Confirm;
 "folder open","target profile?",Confirm;
 "maintenance status","",Read;
 "maintenance configure","interval-days ids",Confirm;
 "maintenance run","id",Confirm;
 "migration import","",Form;
 "migration export","id",Form;
 "migration update-login","id",Form;
 "codex list","id",Confirm;
 "codex open","id thread",Confirm;
 "codex new","id",Confirm;
 "manager open","profile?",Direct;
 "manager exit","",Confirm;
}
impl Call {
    pub fn get(&self, key: &str) -> Option<&str> {
        self.args.get(key).map(String::as_str)
    }
    pub fn arg(&self, key: &str) -> &str {
        self.get(key).unwrap_or_default()
    }
    pub fn validate(&self) -> Result<&'static Spec> {
        if self.schema_version != VERSION {
            return Err(fail(
                "PROTOCOL",
                "CLI and manager require the same protocol version.",
            ));
        }
        let spec = COMMANDS
            .iter()
            .find(|s| s.command == self.command)
            .ok_or_else(invalid)?;
        if uuid::Uuid::parse_str(&self.request_id).is_err()
            || !(1..=300).contains(&self.timeout)
            || spec
                .fields()
                .any(|(key, required)| required && self.get(key).is_none())
            || self.args.iter().any(|(k, v)| {
                !spec.fields().any(|(a, _)| a == k)
                    || v.len() > 8192
                    || v.chars().any(|c| {
                        c.is_control()
                            || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
                    })
                    || v.trim().is_empty()
            })
            || self.wait
                && !matches!(
                    self.command.as_str(),
                    "instance start" | "instance restart" | "instance stop" | "instance force-stop"
                )
            || self
                .get("app")
                .is_some_and(|x| !matches!(x, "chatgpt" | "antigravity" | "claude"))
            || self
                .get("replace")
                .is_some_and(|x| !matches!(x, "true" | "false"))
            || self
                .get("request-id")
                .is_some_and(|x| uuid::Uuid::parse_str(x).is_err())
            || self
                .get("url")
                .is_some_and(|x| x.contains(['@', '?', '#']) || !x.starts_with("http://"))
        {
            return Err(invalid());
        }
        Ok(spec)
    }
}
pub fn schema() -> Value {
    let variants=COMMANDS.iter().map(|s|{
 let mut props=serde_json::Map::new();let mut required=vec![];
 for (name,must) in s.fields(){props.insert(name.into(),json!({"type":"string","minLength":1,"maxLength":8192}));if must{required.push(name)}}
 json!({"properties":{"command":{"const":s.command},"args":{"type":"object","properties":props,"required":required,"additionalProperties":false}},"x-policy":s.policy})
 }).collect::<Vec<_>>();
    json!({"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","required":["command","args"],"additionalProperties":false,"properties":{"command":{"type":"string"},"args":{"type":"object"}},"oneOf":variants})
}
pub async fn receive<T: AsyncRead + Unpin>(io: &mut T, limit: usize) -> std::io::Result<Vec<u8>> {
    let n = io.read_u32_le().await? as usize;
    if n == 0 || n > limit {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    let mut bytes = vec![0; n];
    io.read_exact(&mut bytes).await?;
    Ok(bytes)
}
pub async fn send<T: AsyncWrite + Unpin>(
    io: &mut T,
    data: &impl Serialize,
    limit: usize,
) -> std::io::Result<()> {
    let bytes = serde_json::to_vec(data)?;
    if bytes.len() > limit {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    io.write_u32_le(bytes.len() as u32).await?;
    io.write_all(&bytes).await
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catalog_and_schema_agree() {
        let schema = schema();
        assert_eq!(schema["oneOf"].as_array().unwrap().len(), COMMANDS.len());
        let mut names = std::collections::HashSet::new();
        for s in COMMANDS {
            assert!(names.insert(s.command));
        }
    }
    #[tokio::test]
    async fn reject_oversize_before_allocating() {
        assert!(
            receive(&mut &u32::MAX.to_le_bytes()[..], MAX_REQUEST)
                .await
                .is_err()
        );
    }
}
