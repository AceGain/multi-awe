use crate::models::{ProcessInfo, ProfileMetrics};

impl ProfileMetrics {
    /// Reuse the processes selected for lifecycle detection, excluding helpers.
    /// A missing counter invalidates only its own total, never the other column.
    pub(super) fn from_app_processes(apps: &[&ProcessInfo]) -> Self {
        if apps.is_empty() {
            return Self::default();
        }
        Self {
            count: apps.len(),
            cpu: apps.iter().map(|p| p.cpu).sum(),
            memory: apps.iter().map(|p| p.memory).sum(),
        }
    }
}
