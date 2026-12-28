use serde_json::Value;
use std::hash::{DefaultHasher, Hash, Hasher};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Badge {
    Offline,
    Fault,
    Stopped,
    Disconnected,
    Partial,
    Pending,
    Paused,
    Running,
    Unpaired,
    Ready,
}

pub fn active(s: &Value) -> Option<i32> {
    let rows = s["history"].as_array();
    if rows.is_some_and(|r| r.iter().any(|v| v["state"] == "unknown")) {
        return None;
    }
    let count = s["lifecycle"]["active"]
        .as_u64()
        .or_else(|| Some(rows?.iter().filter(|v| v["state"] == "active").count() as u64))?;
    count.try_into().ok()
}
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct TrayState {
    pub badge: Badge,
    pub pid: Option<u64>,
    pending: Option<u64>,
    muted: bool,
    activity: u64,
    pub active: Option<i32>,
    pub draining: bool,
}
impl TrayState {
    pub fn from_status(s: &Value) -> Self {
        let count = active(s);
        // A short run can start and finish between two polls without changing the badge.
        let mut activity = DefaultHasher::new();
        for field in ["history", "spaces", "deliveries", "mode"] {
            s[field].hash(&mut activity);
        }
        Self {
            badge: Badge::from_status(s, count),
            pid: s["pid"].as_u64(),
            pending: s["pending"].as_u64(),
            muted: s["lifecycle"]["muted"] == true,
            active: count,
            activity: activity.finish(),
            draining: s["lifecycle"]["draining"] == true,
        }
    }
    pub fn flick(self, previous: Option<Self>) -> bool {
        previous.is_some_and(|old| {
            let safety = matches!(self.badge, Badge::Fault | Badge::Stopped);
            (!self.muted || safety)
                && (old.badge != self.badge
                    || old.pending != self.pending
                    || old.activity != self.activity
                    || old.draining != self.draining
                    || old.active != self.active)
        })
    }
    pub fn notification(self) -> Option<Badge> {
        (self.badge.alert() && (!self.muted || matches!(self.badge, Badge::Fault | Badge::Stopped)))
            .then_some(self.badge)
    }
}
impl Badge {
    fn from_status(s: &Value, count: Option<i32>) -> Self {
        let spaces = s["spaces"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        let failed = spaces.iter().filter(|v| v["connected"] == false).count();
        if s.is_null() {
            Self::Offline
        } else if s["lifecycle"]["blocked"] == true || count.is_none() {
            Self::Fault
        } else if s["mode"] == "stopped" {
            Self::Stopped
        } else if failed > 0 && failed == spaces.len() {
            Self::Disconnected
        } else if s["pending"].as_u64().unwrap_or_default() > 0 {
            Self::Pending
        } else if failed > 0 {
            Self::Partial
        } else if s["paused"] == true || s["lifecycle"]["draining"] == true {
            Self::Paused
        } else if count.unwrap_or_default() > 0 {
            Self::Running
        } else if spaces.is_empty() {
            Self::Unpaired
        } else if s["lifecycle"]["accepting"] == false {
            Self::Paused
        } else {
            Self::Ready
        }
    }
    pub fn label(self) -> (&'static str, &'static str) {
        match self {
            Self::Offline => ("?", "服务不可用 / Service unavailable"),
            Self::Fault => ("!!", "需要检查 / Check Runner"),
            Self::Stopped => ("■", "紧急停止 / Emergency stop"),
            Self::Disconnected => ("×", "连接失败 / Connections failed"),
            Self::Partial => ("△", "部分连接异常 / Some connections failed"),
            Self::Pending => ("!", "待处理 / Needs attention"),
            Self::Paused => ("Ⅱ", "暂停接单 / Not accepting work"),
            Self::Running => ("▶", "执行中 / Running"),
            Self::Unpaired => ("○", "未连接 / Not paired"),
            Self::Ready => ("✓", "待命 / Ready"),
        }
    }
    pub fn alert(self) -> bool {
        matches!(
            self,
            Self::Fault | Self::Pending | Self::Partial | Self::Disconnected | Self::Stopped
        )
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn flick_only_on_new_activity() {
        let mut s = json!({"pid":1,"history":[],"pending":1,"lifecycle":{"muted":false}});
        let initial = TrayState::from_status(&s);
        assert!(!initial.flick(None));
        s["pid"] = json!(2);
        assert!(!TrayState::from_status(&s).flick(Some(initial)));
        for (field, value) in [
            ("pending", json!(2)),
            ("history", json!([{"id":"a","state":"completed"}])),
            ("deliveries", json!(1)),
        ] {
            let before = TrayState::from_status(&s);
            s[field] = value;
            let after = TrayState::from_status(&s);
            assert!(after.flick(Some(before)));
            assert!(!after.flick(Some(after)));
        }
        s["lifecycle"]["muted"] = json!(true);
        assert!(!TrayState::from_status(&s).flick(Some(initial)));
        s["mode"] = json!("stopped");
        assert!(TrayState::from_status(&s).flick(Some(initial)));
    }
    #[test]
    fn quiet_keeps_badge_and_safety_alerts() {
        let mut s = json!({"history":[],"pending":2,"lifecycle":{"muted":true}});
        assert_eq!(TrayState::from_status(&s).badge, Badge::Pending);
        assert_eq!(TrayState::from_status(&s).notification(), None);
        s["mode"] = json!("stopped");
        assert_eq!(
            TrayState::from_status(&s).notification(),
            Some(Badge::Stopped)
        );
        s["history"] = json!([{"state":"unknown"}]);
        assert_eq!(
            TrayState::from_status(&s).notification(),
            Some(Badge::Fault)
        );
    }
    #[test]
    fn attention_overrides_activity_and_clears() {
        let mut s = json!({"history":[{"state":"active"}],"pending":2,"spaces":[{}]});
        assert_eq!(TrayState::from_status(&s).badge, Badge::Pending);
        s["pending"] = json!(0);
        assert_eq!(TrayState::from_status(&s).badge, Badge::Running);
        s["history"][0]["state"] = json!("unknown");
        assert_eq!(TrayState::from_status(&s).badge, Badge::Fault);
        assert_eq!(active(&s), None);
        s["history"] = json!([]);
        assert_eq!(TrayState::from_status(&s).badge, Badge::Ready);
    }
}
